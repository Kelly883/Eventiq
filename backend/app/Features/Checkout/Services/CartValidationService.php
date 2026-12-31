<?php

namespace App\Features\Checkout\Services;

use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Ticket;
use App\Features\Pricing\Services\EffectivePricingService;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Single eligibility/limit/pricing check shared by cart verification and
 * checkout order creation, so what the cart quotes is exactly what
 * checkout will accept and charge.
 *
 * Standard: one order = one event (orders.event_id is singular). A cart
 * spanning multiple events is rejected with a clear per-line reason;
 * the buyer checks out per event.
 *
 * Eligibility per line: tier exists, belongs to the (single) event,
 * event published and not past, tier published/active/visible and inside
 * its sale window, tier currency matches the checkout currency.
 * Limits per aggregated line: min_purchase, max_purchase,
 * max_per_customer counting tickets the user already owns (valid /
 * checked-in) plus quantities on their other pending orders, and tier
 * availability (quantity - sold_count, sold_count includes live
 * reservations; quantity null = unlimited). Plus an aggregate
 * per-order cap (MAX_TOTAL_QUANTITY_PER_ORDER) across all lines.
 */
class CartValidationService
{
    /**
     * Aggregate per-order quantity cap, independent of line count.
     * Per-line validation allows up to 1000 units on each of up to
     * 50 lines (50,000 units), so without an aggregate cap one
     * pending order could hoard an event's whole inventory across
     * tiers. 1000 total units matches the existing single-line max,
     * so no previously-valid single-line order changes; only the
     * multi-line multiplication is removed. Tier-level
     * max_purchase / max_per_customer still apply on top.
     */
    public const MAX_TOTAL_QUANTITY_PER_ORDER = 1000;

    public function __construct(private EffectivePricingService $pricing)
    {
    }

    public function currency(): string
    {
        return strtoupper((string) config('payment.currency', 'NGN'));
    }

    /**
     * @param  array<int, array{ticket_tier_id: int, quantity: int}>  $items
     * @return array{valid: bool, currency: string, total: float, event_id: ?int,
     *               lines: array<int, array>, errors: array<int, string>}
     */
    /**
     * Retry-once wrapper: cart verify is a read, so an inherited
     * aborted/poisoned pooled connection (25P02 et al., prod
     * 2026-12-28 verify 500 window) must self-heal instead of
     * failing the buyer's price/availability check. Only outside
     * a transaction — inside checkout's transaction the caller
     * owns whole-transaction retry and a mid-transaction retry
     * here could mask the primary error. The real SQLSTATE and
     * failing query are logged so the primary error is never
     * hidden behind the masked 25P02 again.
     */
    public function validate(array $items, ?User $user = null, ?int $expectedEventId = null, ?\Illuminate\Support\Collection $preloadedTiers = null): array
    {
        try {
            return $this->validateOnce($items, $user, $expectedEventId, $preloadedTiers);
        } catch (QueryException $e) {
            $state = (string) ($e->errorInfo[0] ?? $e->getCode());
            if (DB::transactionLevel() > 0
                || ! in_array($state, ['25P02', '40001', '40P01', '57P01', '08006', '08003'], true)) {
                throw $e;
            }
            Log::warning('cart_validation.retry_after_connection_state', [
                'sqlstate' => $state,
                'query' => $e->getSql(),
                'error' => $e->getMessage(),
            ]);
            \App\Support\AbortedConnectionGuard::clear('cart_validation_retry', $user?->id !== null ? (string) $user->id : null);
            try {
                DB::reconnect();
            } catch (\Throwable) {
            }

            return $this->validateOnce($items, $user, $expectedEventId, $preloadedTiers);
        }
    }

    private function validateOnce(array $items, ?User $user = null, ?int $expectedEventId = null, ?\Illuminate\Support\Collection $preloadedTiers = null): array
    {
        $currency = $this->currency();

        // Aggregate duplicate lines before any limit/availability check.
        $requested = [];
        foreach ($items as $item) {
            $tierId = (int) $item['ticket_tier_id'];
            $requested[$tierId] = ($requested[$tierId] ?? 0) + (int) $item['quantity'];
        }
        ksort($requested);

        $totalQuantity = array_sum($requested);
        if ($totalQuantity > self::MAX_TOTAL_QUANTITY_PER_ORDER) {
            return [
                'valid' => false,
                'currency' => $currency,
                'total' => 0.0,
                'event_id' => $expectedEventId,
                'lines' => [],
                'errors' => [
                    'total_quantity' => 'You can purchase at most '
                        . self::MAX_TOTAL_QUANTITY_PER_ORDER
                        . " ticket(s) per order in total (requested {$totalQuantity}).",
                ],
            ];
        }

        // Checkout passes its lockForUpdate() rows so revalidation
        // under lock needs no second ticket_tiers select (prod
        // 2026-12-28: that select 25P02ed inside the transaction).
        // Explicit columns, never SELECT *: a diverged extra
        // column (generated/policy-backed) on ticket_tiers must
        // not break the buyer-facing price check (prod
        // 2026-12-28 row-dependent verify 500 window).
        $tiers = $preloadedTiers !== null
            ? $preloadedTiers->keyBy('id')
            : TicketTier::with(['event' => fn ($q) => $q->select([
                    'id', 'organizer_id', 'status', 'is_public',
                    'start_datetime', 'end_datetime', 'deleted_at',
                ])])
                ->select([
                    'id', 'event_id', 'name', 'price', 'early_bird_price',
                    'early_bird_end_date', 'quantity', 'sold_count',
                    'min_purchase', 'max_purchase', 'max_per_customer',
                    'sales_start_date', 'sales_end_date', 'status',
                    'currency', 'is_active', 'is_visible', 'deleted_at',
                ])
                ->whereIn('id', array_keys($requested))
                ->get()
                ->keyBy('id');

        $eventIds = $tiers->filter(fn ($t) => ! $t->event || $t->event->is_public || $this->canAccessPrivateEvent($t->event, $user))->pluck('event_id')->unique()->values();
        $mixedEvents = $eventIds->count() > 1;

        $lines = [];
        $errors = [];
        $total = 0.0;

        foreach ($requested as $tierId => $quantity) {
            $tier = $tiers->get($tierId);
            $line = [
                'ticket_tier_id' => $tierId,
                'quantity' => $quantity,
                'valid' => true,
                'reason' => null,
            ];

            $fail = function (string $reason) use (&$line, &$errors, $tierId) {
                $line['valid'] = false;
                $line['reason'] = $reason;
                $errors[$tierId] = $reason;
            };

            if (! $tier) {
                $fail('Ticket tier not found or no longer available.');
                $lines[] = $line;
                continue;
            }

            // Private (non-public) events are invisible on every
            // discovery surface; cart-verify must not become an
            // enumeration oracle for their tiers/prices/inventory
            // via sequential tier ids. Owner/admin excepted.
            if ($tier->event && ! $tier->event->is_public && ! $this->canAccessPrivateEvent($tier->event, $user)) {
                $fail('Ticket tier not found or no longer available.');
                $lines[] = $line;
                continue;
            }

            $line['event_id'] = (int) $tier->event_id;
            $line['name'] = $tier->name;
            $line['currency'] = strtoupper((string) ($tier->currency ?: $currency));

            if ($mixedEvents) {
                $fail('Cart contains tickets for multiple events. Please check out one event at a time.');
            } elseif ($expectedEventId !== null && (int) $tier->event_id !== $expectedEventId) {
                $fail("{$tier->name} does not belong to the selected event.");
            } elseif ($reason = $this->eligibilityReason($tier, $currency)) {
                $fail($reason);
            } elseif ($reason = $this->limitReason($tier, $quantity, $user)) {
                $fail($reason);
            }

            if ($line['valid']) {
                $quote = $this->pricing->resolve($tier, $quantity);
                $line['unit_price'] = (float) $quote['price'];
                $line['line_total'] = round((float) $quote['price'] * $quantity, 2);
                $line['pricing_source'] = $quote['source'];
                $line['pricing_window_id'] = $quote['window']?->id;
                $line['available'] = $tier->quantity === null
                    ? null
                    : max(0, (int) $tier->quantity - (int) $tier->sold_count);
                $total += $line['line_total'];
            }

            $lines[] = $line;
        }

        return [
            'valid' => $errors === [],
            'currency' => $currency,
            'total' => round($total, 2),
            'event_id' => $mixedEvents ? null : ($eventIds->first() ? (int) $eventIds->first() : $expectedEventId),
            'lines' => $lines,
            'errors' => $errors,
        ];
    }

    private function canAccessPrivateEvent(Event $event, ?User $user): bool
    {
        if (! $user) {
            return false;
        }
        if (method_exists($user, 'hasRole') && $user->hasRole('admin')) {
            return true;
        }
        $organizer = $event->relationLoaded('organizer') ? $event->organizer : $event->organizer()->first();

        return $organizer && (string) ($organizer->user_id ?? $organizer->userId ?? '') === (string) $user->id;
    }

    private function eligibilityReason(TicketTier $tier, string $currency): ?string
    {
        $event = $tier->event;
        if (! $event || $event->trashed()) {
            return 'Ticket tier not found or no longer available.';
        }
        if ($event->status !== 'published') {
            return $event->status === 'cancelled'
                ? 'This event has been cancelled.'
                : 'This event is not on sale.';
        }
        $eventEnd = $event->end_datetime ?? $event->start_datetime;
        if ($eventEnd && $eventEnd->isPast()) {
            return 'This event has already taken place.';
        }
        if (! $tier->is_active || $tier->status !== 'published' || $tier->is_visible === false) {
            return "{$tier->name} is not on sale.";
        }
        $now = now();
        if ($tier->sales_start_date && $now->isBefore($tier->sales_start_date)) {
            return "Sales for {$tier->name} have not started yet.";
        }
        if ($tier->sales_end_date && $now->isAfter($tier->sales_end_date)) {
            return "Sales for {$tier->name} have ended.";
        }
        if ($tier->currency && strtoupper((string) $tier->currency) !== $currency) {
            return "{$tier->name} is priced in " . strtoupper((string) $tier->currency)
                . " and cannot be checked out in {$currency}.";
        }

        return null;
    }

    private function limitReason(TicketTier $tier, int $quantity, ?User $user): ?string
    {
        $min = max(1, (int) ($tier->min_purchase ?? 1));
        if ($quantity < $min) {
            return "You must purchase at least {$min} ticket(s) for {$tier->name}.";
        }
        if ($tier->max_purchase !== null && $quantity > (int) $tier->max_purchase) {
            return "You can purchase at most {$tier->max_purchase} ticket(s) at a time for {$tier->name}.";
        }
        if ($tier->max_per_customer !== null) {
            $already = $user ? $this->alreadyHeld($user, $tier) : 0;
            if ($already + $quantity > (int) $tier->max_per_customer) {
                return "You can purchase at most {$tier->max_per_customer} ticket(s) for {$tier->name}"
                    . ($already > 0 ? " (you already hold {$already})." : '.');
            }
        }
        if ($tier->quantity !== null) {
            $available = max(0, (int) $tier->quantity - (int) $tier->sold_count);
            if ($quantity > $available) {
                return $available === 0
                    ? "{$tier->name} is sold out."
                    : "Only {$available} left for {$tier->name}, requested {$quantity}.";
            }
        }

        return null;
    }

    /**
     * Post-creation max_per_customer recheck (checkout race guard).
     * Validation counts owned + pending before the order exists, so
     * two concurrent checkouts can both pass the limit before either
     * pending order counts. Checkout calls this AFTER its order
     * items are persisted (autocommit, no transaction to lock in —
     * see CheckoutController): alreadyHeld() now includes this
     * order and any concurrent winner, and an over-limit result
     * makes checkout compensate (delete order/items, release
     * reservations) instead of silently exceeding the purchase
     * limit. Both racers may be refused; a retry then succeeds —
     * the safe direction for a cap, same as the Tier 0 sales cap.
     *
     * @param  iterable<TicketTier>  $tiers
     */
    public function perCustomerLimitExceeded(User $user, iterable $tiers): ?string
    {
        foreach ($tiers as $tier) {
            if ($tier->max_per_customer === null) {
                continue;
            }
            $held = $this->alreadyHeld($user, $tier);
            if ($held > (int) $tier->max_per_customer) {
                return "You can purchase at most {$tier->max_per_customer} ticket(s) for {$tier->name}"
                    . " (you already hold {$held}).";
            }
        }

        return null;
    }

    /**
     * Tickets the user already holds for this tier: issued valid /
     * checked-in tickets plus quantities reserved on other pending
     * orders (a pending order holds inventory until it expires/fails).
     */
    private function alreadyHeld(User $user, TicketTier $tier): int
    {
        $owned = Ticket::where('user_id', $user->id)
            ->where('ticket_tier_id', $tier->id)
            ->whereIn('status', ['valid', 'checked_in'])
            ->count();

        $pending = (int) OrderItem::where('ticket_tier_id', $tier->id)
            ->whereHas('order', fn ($q) => $q
                ->where('user_id', $user->id)
                ->where('status', 'pending'))
            ->sum('quantity');

        return $owned + $pending;
    }
}

<?php

namespace App\Features\Pricing\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Pricing\Models\PricingWindow;
use App\Models\TicketTier;
use Carbon\Carbon;
use Illuminate\Support\Facades\DB;

/**
 * Single source of truth for the price a buyer is shown AND charged.
 *
 * Precedence (highest first):
 *   1. Active pricing window for the tier — is_active, now within
 *      [start_date_time, end_date_time], price > 0, and (when
 *      quantity_limit is set) enough quantity remaining for the whole
 *      requested line. Active windows for one tier cannot overlap (the
 *      organizer API returns 409), but legacy/direct rows still resolve
 *      deterministically: highest priority, then earliest start, then
 *      earliest created_at, then id.
 *   2. Early-bird price, while early_bird_end_date is in the future.
 *   3. Tier base price.
 *
 * Quantity lifecycle: unlike TicketTier.sold_count (incremented only at
 * paid fulfilment, with no reservation), a window's quantity_limit is a
 * price-allocation cap and the price is locked at order creation — so
 * window quantity is RESERVED atomically at order creation (conditional
 * UPDATE, never oversells) and released exactly once when the order
 * reaches a terminal non-paid state (failed/abandoned/expired/cancelled)
 * or is fully refunded/charged back. Paid/completed and
 * partially-refunded orders keep their reservation. If the winning
 * window is exhausted before the reservation lands, the line is
 * re-priced to the next applicable price instead of overselling.
 */
class EffectivePricingService
{
    /**
     * Quote only (no reservation). Used by display surfaces and cart
     * verification so they show the same price checkout will charge for
     * the same quantity at the same instant.
     *
     * @return array{price: float, source: string, window: ?PricingWindow}
     */
    public function resolve(TicketTier $tier, int $quantity = 1, ?Carbon $now = null, array $excludeWindowIds = []): array
    {
        $now ??= now();

        $window = $this->candidateWindows($tier, $quantity, $now, $excludeWindowIds)->first();
        if ($window) {
            return ['price' => round((float) $window->price, 2), 'source' => 'pricing_window', 'window' => $window];
        }

        if ($tier->early_bird_price !== null
            && (float) $tier->early_bird_price > 0
            && $tier->early_bird_end_date !== null
            && $now->lt($tier->early_bird_end_date)) {
            return ['price' => round((float) $tier->early_bird_price, 2), 'source' => 'early_bird', 'window' => null];
        }

        return ['price' => round((float) $tier->price, 2), 'source' => 'base', 'window' => null];
    }

    /**
     * Resolve and, when a window wins, atomically reserve its quantity.
     * Must be called inside the order-creation transaction. If the
     * conditional reservation loses a race (window exhausted between the
     * quote and the UPDATE), the line is re-priced to the next applicable
     * price rather than overselling the window.
     *
     * @return array{price: float, source: string, window: ?PricingWindow, reserved: bool}
     */
    public function resolveAndReserve(TicketTier $tier, int $quantity, ?Carbon $now = null): array
    {
        $excluded = [];

        while (true) {
            $quote = $this->resolve($tier, $quantity, $now, $excluded);

            if (! $quote['window']) {
                return $quote + ['reserved' => false];
            }

            if ($quote['window']->incrementSold($quantity)) {
                return $quote + ['reserved' => true];
            }

            $excluded[] = $quote['window']->id;
        }
    }

    /**
     * Release every still-held window reservation on an order. Idempotent:
     * each item's reservation flag is claimed with a conditional UPDATE,
     * so duplicate webhooks / repeated terminal transitions / reconciliation
     * re-runs release at most once and quantity_sold never goes negative.
     */
    public function releaseOrder(Order $order): void
    {
        if (! $this->hasReservationColumns()) {
            return;
        }

        // Autocommit: conditional claims are idempotent; explicit
        // transactions abort on the Neon pooler (25P02).
        $items = OrderItem::where('order_id', $order->id)
            ->whereNotNull('pricing_window_id')
            ->where('pricing_window_reserved', true)
            ->get();

        foreach ($items as $item) {
            // Audit #99 residual: never release an in-flight
            // re-reserve claim out from under its owner. Wait for
            // it to finalize/compensate, then claim the release
            // only on a settled (tokenless) hold.
            if ($this->hasClaimTokenColumn()
                && $this->waitForClaimToSettle($item->id) === 'in_progress') {
                \Illuminate\Support\Facades\Log::warning(
                    'EffectivePricingService: release skipped, re-reserve claim still in flight',
                    ['order_id' => $order->id, 'order_item_id' => $item->id]
                );
                continue;
            }

            $query = OrderItem::whereKey($item->id)
                ->where('pricing_window_reserved', true);
            if ($this->hasClaimTokenColumn()) {
                $query->whereNull('pricing_window_claim_token');
            }
            if ($query->update(['pricing_window_reserved' => false]) === 1) {
                $window = PricingWindow::withTrashed()->find($item->pricing_window_id);
                $window?->decrementSold((int) $item->quantity);
            }
        }
    }

    /**
     * Whether every window-priced item whose reservation was released can
     * be re-reserved (late payment arriving after expiry/failure). With
     * $lockRows the window rows are locked for the caller's transaction.
     */
    public function canReReserveOrder(Order $order, bool $lockRows = false): bool
    {
        if (! $this->hasReservationColumns()) {
            return true;
        }

        foreach ($this->unreservedWindowItems($order) as $item) {
            $query = PricingWindow::withTrashed()->whereKey($item->pricing_window_id);
            if ($lockRows) {
                $query->lockForUpdate();
            }
            $window = $query->first();

            if (! $window) {
                return false;
            }
            if ($window->quantity_limit !== null
                && $window->quantity_sold + $item->quantity > $window->quantity_limit) {
                return false;
            }
        }

        return true;
    }

    /**
     * Re-reserve released window quantity for a resurrected (late-paid)
     * order. Returns false without partial holds if any window is now
     * exhausted; the caller must then refund rather than fulfil.
     *
     * Audit #99 residual: the boolean claim carried no ownership.
     * A run that lost the claim returned success while the winner
     * could still fail and compensate (caller fulfils AND the
     * winner's caller refunds), and compensation flipped the flag
     * unconditionally, releasing claims other runs had taken.
     * Claims now carry a per-run token held until the whole order
     * finalizes: lost claims wait for the owner to settle (held =
     * success, freed = retry the claim, still in flight after the
     * wait = fail closed), and compensation only releases claims
     * still bearing this run's token, decrementing only then.
     * Two runs splitting the items therefore both fail closed and
     * compensate their own holds rather than double-reserving.
     */
    public function reReserveOrder(Order $order): bool
    {
        if (! $this->hasReservationColumns()) {
            return true;
        }

        // Autocommit: conditional UPDATEs + manual compensation;
        // explicit transactions abort on the Neon pooler (25P02).
        $token = (string) \Illuminate\Support\Str::uuid();
        $held = [];

        foreach ($this->unreservedWindowItems($order) as $item) {
            $claim = $this->claimItem($item, $token);
            if ($claim === 'held_by_other') {
                continue;
            }
            if ($claim !== 'claimed') {
                $this->compensateHolds($held, $token);

                return false;
            }

            $window = PricingWindow::withTrashed()->find($item->pricing_window_id);
            if (! $window || ! $window->incrementSold((int) $item->quantity)) {
                $this->releaseClaim($item, $token);
                $this->compensateHolds($held, $token);

                return false;
            }

            $held[] = [$item, $window];
        }

        return $this->finalizeHolds($held, $token);
    }

    /**
     * Reserve one released item (fulfilment fallback path, which
     * previously incremented first and then set the flag
     * unconditionally, double-counting against a concurrent
     * re-reserve). True when the item's quantity is held.
     */
    public function reserveReleasedItem(OrderItem $item): bool
    {
        if (! $this->hasReservationColumns() || empty($item->pricing_window_id)) {
            return false;
        }

        $token = (string) \Illuminate\Support\Str::uuid();
        $claim = $this->claimItem($item, $token);
        if ($claim === 'held_by_other') {
            return true;
        }
        if ($claim !== 'claimed') {
            return false;
        }

        $window = PricingWindow::withTrashed()->find($item->pricing_window_id);
        if (! $window || ! $window->incrementSold((int) $item->quantity)) {
            $this->releaseClaim($item, $token);

            return false;
        }

        return $this->finalizeHolds([[$item, $window]], $token);
    }

    /**
     * Claim one item for this run, waiting out a concurrent
     * owner's claim. Returns 'claimed', 'held_by_other' (settled
     * hold owned elsewhere), or 'unavailable' (still in flight
     * after the wait — fail closed).
     */
    private function claimItem(OrderItem $item, string $token): string
    {
        while (true) {
            $query = OrderItem::whereKey($item->id)
                ->where('pricing_window_reserved', false);
            $attrs = ['pricing_window_reserved' => true];
            if ($this->hasClaimTokenColumn()) {
                $query->whereNull('pricing_window_claim_token');
                $attrs['pricing_window_claim_token'] = $token;
            }
            if ($query->update($attrs) === 1) {
                return 'claimed';
            }

            $state = $this->waitForClaimToSettle($item->id);
            if ($state === 'held') {
                return 'held_by_other';
            }
            if ($state === 'in_progress') {
                return 'unavailable';
            }
            // 'free': the owner compensated; retry the claim.
        }
    }

    /**
     * Poll an item until its claim settles: 'held' (reserved, no
     * owner token), 'free' (unreserved, no token), or
     * 'in_progress' (token still present after ~2s — the owner
     * crashed or is wedged; callers fail closed rather than
     * stealing a claim whose increment may already have landed).
     * Without the token column (pre-migration), a reserved flag
     * that stays set across the poll is taken as held.
     */
    private function waitForClaimToSettle($itemId): string
    {
        $hasToken = $this->hasClaimTokenColumn();
        for ($attempt = 0; $attempt < 40; $attempt++) {
            $row = OrderItem::whereKey($itemId)->first();
            if (! $row) {
                return 'free';
            }
            $reserved = (bool) $row->pricing_window_reserved;
            $claimToken = $hasToken ? $row->pricing_window_claim_token : null;
            if ($claimToken === null) {
                if (! $hasToken && $reserved && $attempt < 3) {
                    usleep(50_000);
                    continue;
                }

                return $reserved ? 'held' : 'free';
            }
            usleep(50_000);
        }

        return 'in_progress';
    }

    /** Release this run's claim on one item (no increment landed). */
    private function releaseClaim(OrderItem $item, string $token): void
    {
        $query = OrderItem::whereKey($item->id)
            ->where('pricing_window_reserved', true);
        $attrs = ['pricing_window_reserved' => false];
        if ($this->hasClaimTokenColumn()) {
            $query->where('pricing_window_claim_token', $token);
            $attrs['pricing_window_claim_token'] = null;
        }
        $query->update($attrs);
    }

    /**
     * Undo this run's holds: only claims still bearing this
     * run's token are released, and quantity is decremented only
     * for a claim actually released here.
     */
    private function compensateHolds(array $held, string $token): void
    {
        foreach ($held as [$heldItem, $heldWindow]) {
            $query = OrderItem::whereKey($heldItem->id)
                ->where('pricing_window_reserved', true);
            $attrs = ['pricing_window_reserved' => false];
            if ($this->hasClaimTokenColumn()) {
                $query->where('pricing_window_claim_token', $token);
                $attrs['pricing_window_claim_token'] = null;
            }
            if ($query->update($attrs) === 1) {
                $heldWindow->decrementSold((int) $heldItem->quantity);
            }
        }
    }

    /**
     * Clear this run's tokens, converting claims to settled
     * holds. If a claim was released/stolen meanwhile, its
     * increment is decremented and the order fails closed.
     */
    private function finalizeHolds(array $held, string $token): bool
    {
        if ($held === [] || ! $this->hasClaimTokenColumn()) {
            return true;
        }

        $ids = array_map(fn ($pair) => $pair[0]->id, $held);
        $finalized = OrderItem::whereIn('id', $ids)
            ->where('pricing_window_reserved', true)
            ->where('pricing_window_claim_token', $token)
            ->update(['pricing_window_claim_token' => null]);

        if ($finalized === count($held)) {
            return true;
        }

        $settledOurs = [];
        foreach ($held as [$heldItem, $heldWindow]) {
            $row = OrderItem::whereKey($heldItem->id)->first();
            if ($row
                && (bool) $row->pricing_window_reserved
                && $row->pricing_window_claim_token === null) {
                // Finalized by us above; released below.
                $settledOurs[] = [$heldItem, $heldWindow];
            } else {
                // Our increment landed but the claim is gone (or
                // still tokened): give the quantity back and clear
                // any token of ours that remains.
                $heldWindow->decrementSold((int) $heldItem->quantity);
                OrderItem::whereKey($heldItem->id)
                    ->where('pricing_window_claim_token', $token)
                    ->update([
                        'pricing_window_reserved' => false,
                        'pricing_window_claim_token' => null,
                    ]);
            }
        }
        // Release the holds that did finalize, so the caller
        // refunding does not leak reservations. Only rows proven
        // settled-ours above are touched.
        foreach ($settledOurs as [$heldItem, $heldWindow]) {
            $released = OrderItem::whereKey($heldItem->id)
                ->where('pricing_window_reserved', true)
                ->whereNull('pricing_window_claim_token')
                ->update(['pricing_window_reserved' => false]);
            if ($released === 1) {
                $heldWindow->decrementSold((int) $heldItem->quantity);
            }
        }

        return false;
    }

    public function orderNeedsReReserve(Order $order): bool
    {
        return $this->hasReservationColumns()
            && $this->unreservedWindowItems($order)->isNotEmpty();
    }

    /**
     * Guard for schemas predating the snapshot migration (and test
     * fixtures that hand-roll order_items). Deliberately NOT cached:
     * different tests/connections present different schemas in one process.
     */
    private function hasReservationColumns(): bool
    {
        return \Illuminate\Support\Facades\Schema::hasColumn('order_items', 'pricing_window_id');
    }

    private function hasClaimTokenColumn(): bool
    {
        return \Illuminate\Support\Facades\Schema::hasColumn(
            'order_items',
            'pricing_window_claim_token'
        );
    }

    private function unreservedWindowItems(Order $order)
    {
        // In-flight claims (reserved with an owner token) count
        // as needing re-reserve: a concurrent run must wait for
        // them to settle, not report success over the top.
        return OrderItem::where('order_id', $order->id)
            ->whereNotNull('pricing_window_id')
            ->where(function ($q) {
                $q->where('pricing_window_reserved', false);
                if ($this->hasClaimTokenColumn()) {
                    $q->orWhereNotNull('pricing_window_claim_token');
                }
            })
            ->get();
    }

    private function candidateWindows(TicketTier $tier, int $quantity, Carbon $now, array $excludeWindowIds)
    {
        // Display lists eager-load ticketTiers.pricingWindows; resolving
        // from the loaded relation (same rules, same order) keeps a
        // 50-event browse page from running one window query per tier.
        // Checkout paths don't eager-load the relation, so they keep
        // querying fresh rows exactly as before.
        if ($tier->relationLoaded('pricingWindows')) {
            return $tier->pricingWindows
                ->filter(fn (PricingWindow $w) => $w->is_active
                    && $w->deleted_at === null
                    && (float) $w->price > 0
                    && $w->start_date_time !== null && $w->start_date_time->lte($now)
                    && $w->end_date_time !== null && $w->end_date_time->gte($now)
                    && ($w->quantity_limit === null || $w->quantity_sold + $quantity <= $w->quantity_limit)
                    && ! in_array($w->id, $excludeWindowIds, true))
                ->sortBy([
                    fn (PricingWindow $a, PricingWindow $b) => $b->priority <=> $a->priority,
                    fn (PricingWindow $a, PricingWindow $b) => $a->start_date_time <=> $b->start_date_time,
                    fn (PricingWindow $a, PricingWindow $b) => $a->created_at <=> $b->created_at,
                    fn (PricingWindow $a, PricingWindow $b) => strcmp((string) $a->id, (string) $b->id),
                ])
                ->values();
        }

        return PricingWindow::query()
            ->where('ticket_category_id', $tier->id)
            ->where('is_active', true)
            ->whereNull('deleted_at')
            ->where('price', '>', 0)
            ->where('start_date_time', '<=', $now)
            ->where('end_date_time', '>=', $now)
            ->where(function ($q) use ($quantity) {
                $q->whereNull('quantity_limit')
                    ->orWhereRaw('quantity_sold + ? <= quantity_limit', [$quantity]);
            })
            ->when($excludeWindowIds !== [], fn ($q) => $q->whereNotIn('id', $excludeWindowIds))
            ->orderByDesc('priority')
            ->orderBy('start_date_time')
            ->orderBy('created_at')
            ->orderBy('id')
            ->get();
    }

}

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
        (function () use ($order) {
            $items = OrderItem::where('order_id', $order->id)
                ->whereNotNull('pricing_window_id')
                ->where('pricing_window_reserved', true)
                ->get();

            foreach ($items as $item) {
                $claimed = OrderItem::whereKey($item->id)
                    ->where('pricing_window_reserved', true)
                    ->update(['pricing_window_reserved' => false]);

                if ($claimed === 1) {
                    $window = PricingWindow::withTrashed()->find($item->pricing_window_id);
                    $window?->decrementSold((int) $item->quantity);
                }
            }
        })();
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
     */
    public function reReserveOrder(Order $order): bool
    {
        if (! $this->hasReservationColumns()) {
            return true;
        }

        // Autocommit: conditional UPDATEs + manual compensation;
            // explicit transactions abort on the Neon pooler (25P02).
            $reReserve = function () use ($order) {
            $held = [];

            foreach ($this->unreservedWindowItems($order) as $item) {
                // Audit #99: claim the item atomically BEFORE
                // incrementing. Two concurrent re-reserve runs
                // (duplicate webhook + reconciliation) previously
                // both read the item unreserved and both incremented
                // quantity_sold. A lost claim means the other run
                // holds this item — skip it (and never compensate a
                // hold we do not own).
                $claimed = OrderItem::whereKey($item->id)
                    ->where('pricing_window_reserved', false)
                    ->update(['pricing_window_reserved' => true]);
                if ($claimed !== 1) {
                    continue;
                }

                $window = PricingWindow::withTrashed()->find($item->pricing_window_id);
                if (! $window || ! $window->incrementSold((int) $item->quantity)) {
                    // Release this claim plus every hold taken above.
                    OrderItem::whereKey($item->id)
                        ->where('pricing_window_reserved', true)
                        ->update(['pricing_window_reserved' => false]);
                    foreach ($held as [$heldItem, $heldWindow]) {
                        OrderItem::whereKey($heldItem->id)
                            ->where('pricing_window_reserved', true)
                            ->update(['pricing_window_reserved' => false]);
                        $heldWindow->decrementSold((int) $heldItem->quantity);
                    }

                    return false;
                }

                $held[] = [$item, $window];
            }

            return true;
            };
        return $reReserve();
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

    private function unreservedWindowItems(Order $order)
    {
        return OrderItem::where('order_id', $order->id)
            ->whereNotNull('pricing_window_id')
            ->where('pricing_window_reserved', false)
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

<?php

namespace App\Features\Checkout\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Models\TicketTier;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Tier inventory reservation, mirroring the pricing-window pattern.
 *
 * ticket_tiers.sold_count is the single availability counter
 * (available = quantity - sold_count; quantity null = unlimited).
 * At order creation each line atomically increments sold_count with a
 * conditional UPDATE that cannot oversell, and the order item is flagged
 * inventory_reserved. The reservation is released exactly once — the flag
 * is claimed with a conditional UPDATE — when the order reaches a
 * terminal non-paid state (failed/abandoned/expired/cancelled) or is
 * fully refunded/charged back. Completed and partially-refunded orders
 * keep it (their tickets are valid). A late payment arriving after a
 * release must re-reserve before fulfilment, or be refunded.
 *
 * Legacy orders created before reservations existed have the flag false
 * and were never counted; fulfilment counts them when it issues tickets
 * and sets the flag, so a later refund still frees the inventory.
 */
class TierInventoryReservationService
{
    /**
     * Atomically reserve $quantity against a tier. Unlimited tiers
     * (quantity null) always succeed. Must be called inside the
     * order-creation transaction so a later line failure rolls the
     * whole reservation back.
     */
    public function reserve(int $tierId, int $quantity): bool
    {
        $updated = DB::table('ticket_tiers')
            ->where('id', $tierId)
            ->where(function ($q) use ($quantity) {
                $q->whereNull('quantity')
                    ->orWhereRaw('sold_count + ? <= quantity', [$quantity]);
            })
            ->update([
                'sold_count' => DB::raw('sold_count + ' . (int) $quantity),
                'updated_at' => now(),
            ]);

        return $updated === 1;
    }

    /** Release every still-held reservation on an order. Idempotent. */
    public function releaseOrder(Order $order): void
    {
        if (! $this->hasReservationColumn()) {
            return;
        }

        // Autocommit: conditional claims are idempotent; explicit
        // transactions abort on the Neon pooler (25P02).
        (function () use ($order) {
            $items = OrderItem::where('order_id', $order->id)
                ->where('inventory_reserved', true)
                ->get();

            foreach ($items as $item) {
                $claimed = OrderItem::whereKey($item->id)
                    ->where('inventory_reserved', true)
                    ->update(['inventory_reserved' => false]);

                if ($claimed === 1) {
                    $this->decrementSold((int) $item->ticket_tier_id, (int) $item->quantity);
                }
            }
        })();
    }

    /** Whether any line's reservation was released (late-payment check). */
    public function orderNeedsReReserve(Order $order): bool
    {
        return $this->hasReservationColumn()
            && OrderItem::where('order_id', $order->id)
                ->where('inventory_reserved', false)
                ->exists();
    }

    /**
     * Re-reserve every released line (late payment after expiry/failure).
     * All-or-nothing: on any shortfall the partial holds are compensated
     * and false is returned; the caller must refund rather than fulfil.
     * Autocommit (no explicit transaction): pooler 25P02 poison.
     */
    public function reReserveOrder(Order $order): bool
    {
        if (! $this->hasReservationColumn()) {
            // Legacy schema without the flag: still enforce availability
            // with the atomic conditional increment.
            // Autocommit: conditional UPDATEs + manual compensation;
            // explicit transactions abort on the Neon pooler (25P02).
            $reReserve = function () use ($order) {
                $held = [];
                foreach ($order->items as $item) {
                    if (! $this->reserve((int) $item->ticket_tier_id, (int) $item->quantity)) {
                        foreach ($held as $heldItem) {
                            $this->decrementSold((int) $heldItem->ticket_tier_id, (int) $heldItem->quantity);
                        }

                        return false;
                    }
                    $held[] = $item;
                }

                return true;
            };
            return $reReserve();
        }

        // Autocommit: conditional UPDATEs + manual compensation;
            // explicit transactions abort on the Neon pooler (25P02).
            $reReserve = function () use ($order) {
            $held = [];
            $items = OrderItem::where('order_id', $order->id)
                ->where('inventory_reserved', false)
                ->orderBy('ticket_tier_id')
                ->get();

            foreach ($items as $item) {
                // Same conditional-claim shape as pricing-window
                // re-reserve (audit #99 sibling): claim before
                // incrementing sold_count so concurrent runs cannot
                // double-count; a lost claim is the other run's hold.
                $claimed = OrderItem::whereKey($item->id)
                    ->where('inventory_reserved', false)
                    ->update(['inventory_reserved' => true]);
                if ($claimed !== 1) {
                    continue;
                }
                if (! $this->reserve((int) $item->ticket_tier_id, (int) $item->quantity)) {
                    OrderItem::whereKey($item->id)
                        ->where('inventory_reserved', true)
                        ->update(['inventory_reserved' => false]);
                    foreach ($held as $heldItem) {
                        OrderItem::whereKey($heldItem->id)
                            ->where('inventory_reserved', true)
                            ->update(['inventory_reserved' => false]);
                        $this->decrementSold((int) $heldItem->ticket_tier_id, (int) $heldItem->quantity);
                    }

                    return false;
                }
                $held[] = $item;
            }

            return true;
            };
        return $reReserve();
    }

    /** Read-only availability check for an order's lines (no reservation). */
    public function canReReserveOrder(Order $order): bool
    {
        $needed = OrderItem::where('order_id', $order->id)
            ->when($this->hasReservationColumn(), fn ($q) => $q->where('inventory_reserved', false))
            ->selectRaw('ticket_tier_id, SUM(quantity) as qty')
            ->groupBy('ticket_tier_id')
            ->get();

        foreach ($needed as $row) {
            $tier = TicketTier::find($row->ticket_tier_id);
            if (! $tier) {
                return false;
            }
            if ($tier->quantity !== null
                && (int) $tier->sold_count + (int) $row->qty > (int) $tier->quantity) {
                return false;
            }
        }

        return true;
    }

    /** Release one autocommit reservation (checkout compensation). */
    public function releaseReservation(int $tierId, int $quantity): void
    {
        $this->decrementSold($tierId, $quantity);
    }

    private function decrementSold(int $tierId, int $quantity): void
    {
        // Floor at zero: a counter drifted by legacy paths must never go
        // negative and silently inflate availability.
        DB::table('ticket_tiers')
            ->where('id', $tierId)
            ->update([
                'sold_count' => DB::raw(
                    'CASE WHEN sold_count >= ' . (int) $quantity
                    . ' THEN sold_count - ' . (int) $quantity . ' ELSE 0 END'
                ),
                'updated_at' => now(),
            ]);
    }

    /**
     * Guard for schemas predating the reservation migration (and test
     * fixtures that hand-roll order_items). Deliberately NOT cached:
     * different tests/connections present different schemas in one process.
     */
    private function hasReservationColumn(): bool
    {
        return Schema::hasColumn('order_items', 'inventory_reserved');
    }
}

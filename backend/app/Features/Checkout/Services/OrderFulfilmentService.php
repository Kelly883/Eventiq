<?php

namespace App\Features\Checkout\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Inventory\Models\TicketInventory;
use App\Features\QRCodeTicketing\Services\QRCodeService;
use App\Models\AnalyticsEventsMetric;
use App\Models\TicketTier;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Issues tickets for a paid order. Idempotent and self-healing: lines
 * already fully issued are untouched, missing tickets (completed order
 * whose fulfilment crashed or never ran) are issued on the next call,
 * so webhook redelivery, reconciliation and the confirmation fetch can
 * all safely heal a completed-without-tickets order. Only completed /
 * partially-refunded orders may be fulfilled — a refunded or
 * charged-back order must never (re-)issue tickets.
 *
 * Inventory: tier sold_count was reserved at order creation
 * (inventory_reserved flag), so fulfilment does not increment it again.
 * Legacy lines without the flag were never counted; fulfilment counts
 * them here and sets the flag so a later refund frees the inventory.
 */
class OrderFulfilmentService
{
    public function __construct(private QRCodeService $qrCodeService)
    {
    }

    /** Whether the order is paid but missing some/all of its tickets. */
    public function needsFulfilment(Order $order): bool
    {
        if (! in_array($order->status, ['completed', 'partially_refunded'], true)) {
            return false;
        }
        $expected = (int) $order->items()->sum('quantity');

        return $expected > 0
            && Ticket::where('order_id', $order->id)->count() < $expected;
    }

    /** Heal a paid order missing tickets; no-op otherwise. */
    public function healIfNeeded(Order $order): int
    {
        return $this->needsFulfilment($order) ? $this->fulfil($order) : 0;
    }

    public function fulfil(Order $order): int
    {
        // AUTOCOMMIT (prod 2026-12-28): explicit multi-statement
        // transactions abort server-side on the Neon pooler (25P02),
        // stranding paid orders pending. No DB::transaction /
        // lockForUpdate here: a per-order cache lock serializes
        // concurrent fulfilment (poll + webhook), every statement
        // is its own implicit transaction, and issuance is
        // shortfall-only so any crash heals on the next call.
        // Acquire FIRST, run second: a catch around lock->block()
        // would also catch issuance failures and retry them
        // unlocked, double-running side effects (CI #847).
        $lock = null;
        try {
            $lock = Cache::lock('fulfil-order:' . $order->id, 30);
            $deadline = microtime(true) + 5;
            while (! $lock->acquire()) {
                if (microtime(true) >= $deadline) {
                    // Another request is fulfilling; the next
                    // poll/redelivery heals any shortfall.
                    return 0;
                }
                usleep(50_000);
            }
        } catch (\Throwable $e) {
            // Lock store unavailable must not strand a paid order:
            // issuance is shortfall-only/idempotent, proceed unlocked.
            Log::warning('OrderFulfilmentService: cache lock unavailable, fulfilling unlocked', [
                'order_id' => $order->id, 'error' => $e->getMessage(),
            ]);
            $lock = null;
        }

        try {
            return $this->issueShortfall($order);
        } finally {
            $lock?->release();
        }
    }

    private function issueShortfall(Order $order): int
    {
            $locked = Order::whereKey($order->id)->first() ?? $order;

            if (! in_array($locked->status, ['completed', 'partially_refunded'], true)) {
                Log::warning('OrderFulfilmentService: refusing to fulfil non-paid order', [
                    'order_id' => $locked->id, 'status' => $locked->status,
                ]);

                return 0;
            }

            // Existing tickets per tier: issue only the shortfall.
            $existingByTier = Ticket::where('order_id', $locked->id)
                ->selectRaw('ticket_tier_id, COUNT(*) as c')
                ->groupBy('ticket_tier_id')
                ->pluck('c', 'ticket_tier_id');

            $issued = 0;
            foreach ($locked->items()->orderBy('ticket_tier_id')->get() as $item) {
                $already = (int) ($existingByTier[$item->ticket_tier_id] ?? 0);
                $missing = max(0, (int) $item->quantity - $already);
                // Consume this tier's existing count so duplicate lines
                // for one tier cannot double-count the same tickets.
                $existingByTier[$item->ticket_tier_id] = max(0, $already - (int) $item->quantity);

                $tier = TicketTier::where('id', $item->ticket_tier_id)->first();
                $inventory = TicketInventory::where('ticket_tier_id', $item->ticket_tier_id)->first();

                for ($i = 0; $i < $missing; $i++) {
                    $ticket = Ticket::create([
                        'order_id' => $locked->id,
                        'event_id' => $locked->event_id,
                        'user_id' => $locked->user_id,
                        'ticket_tier_id' => $item->ticket_tier_id,
                        'ticket_id' => 'TCK-' . Str::uuid(),
                        'attendee_name' => $locked->user->name ?? 'Attendee',
                        'attendee_email' => $locked->user->email ?? 'unknown@example.com',
                        'tier' => $tier->name ?? ('Tier #' . $item->ticket_tier_id),
                        'status' => 'valid',
                    ]);

                    $qrMeta = $this->qrCodeService->generateForTicketWithMeta($ticket);
                    $ticket->update([
                        'qr_code_data' => $qrMeta['encrypted_payload'],
                        'qr_nonce' => $qrMeta['nonce'],
                        // PRD step 288: QR secret stored only as bcrypt hash.
                        'qr_code_secret' => \Illuminate\Support\Facades\Hash::make($qrMeta['nonce']),
                        'qr_code_generated_at' => now(),
                        'qr_code_expires_at' => now()->addDays((int) env('QR_CODE_EXPIRY_DAYS', 30)),
                    ]);
                    // Purchase delivery record per ticket (dashboard
                    // sent; email pending or preference-blocked). The
                    // order email job marks email rows sent/failed;
                    // the retry sweep covers heal/reconcile paths.
                    app(\App\Features\Delivery\Services\TicketResendService::class)
                        ->recordPurchaseDelivery($ticket->fresh());
                    $issued++;
                }

                if ($missing > 0) {
                    if ($inventory) {
                        $inventory->increment('total_sold', $missing);
                    }
                    if ($locked->event_id) {
                        $metric = AnalyticsEventsMetric::where('event_id', $locked->event_id)->first();
                        if ($metric) {
                            $metric->update([
                                'total_tickets_sold' => $metric->total_tickets_sold + $missing,
                                'last_updated_at' => now(),
                            ]);
                        }
                    }
                }

                // Tier inventory: reserved lines were counted at order
                // creation. Unreserved (legacy) lines are counted now —
                // the full line quantity, since any tickets issued by an
                // earlier crashed fulfilment were never counted either —
                // and flagged so refund/release stays exactly-once.
                if (empty($item->inventory_reserved)
                    && \Illuminate\Support\Facades\Schema::hasColumn('order_items', 'inventory_reserved')) {
                    // Conditional claim: only the winner counts the
                    // legacy line, exactly once without a row lock.
                    $claimed = \App\Features\Checkout\Models\OrderItem::whereKey($item->id)
                        ->where('inventory_reserved', false)
                        ->update(['inventory_reserved' => true]);
                    if ($claimed && $tier) {
                        $tier->increment('sold_count', (int) $item->quantity);
                    }
                    $item->inventory_reserved = true;
                }

                // Pricing-window quantity was reserved at order creation
                // (price lock point), so fulfilment must NOT increment it
                // again. Only a line whose reservation was released and
                // somehow reached fulfilment without the webhook/
                // reconciliation re-reserve guard is claimed here; if the
                // window is exhausted the paid tickets still issue and the
                // shortfall is logged rather than overselling the count.
                if ($missing > 0 && $tier
                    && ! \Illuminate\Support\Facades\Schema::hasColumn('order_items', 'inventory_reserved')) {
                    $tier->increment('sold_count', $missing);
                }

                if (! empty($item->pricing_window_id) && ! $item->pricing_window_reserved) {
                    // Audit #99: claim-then-increment via the
                    // pricing service (ownership token, lost-claim
                    // wait, conditional compensation). The old
                    // increment-then-unconditional-flag double
                    // counted against a concurrent re-reserve.
                    $reserved = app(\App\Features\Pricing\Services\EffectivePricingService::class)
                        ->reserveReleasedItem($item);
                    if ($reserved) {
                        $item->pricing_window_reserved = true;
                    } else {
                        Log::warning(
                            'OrderFulfilmentService: pricing window quantity exhausted for paid order item',
                            ['order_id' => $locked->id, 'order_item_id' => $item->id, 'pricing_window_id' => $item->pricing_window_id]
                        );
                    }
                }
            }

            return $issued;
    }
}

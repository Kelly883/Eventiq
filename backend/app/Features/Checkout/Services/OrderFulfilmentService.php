<?php

namespace App\Features\Checkout\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Inventory\Models\TicketInventory;
use App\Features\QRCodeTicketing\Services\QRCodeService;
use App\Models\AnalyticsEventsMetric;
use App\Models\TicketTier;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Issues tickets for a paid order. Idempotent: an order that already
 * has tickets is returned untouched, so webhook redelivery and the
 * synchronous saved-method charge path cannot double-issue.
 */
class OrderFulfilmentService
{
    public function __construct(private QRCodeService $qrCodeService)
    {
    }

    public function fulfil(Order $order): int
    {
        return DB::transaction(function () use ($order) {
            $locked = Order::whereKey($order->id)->lockForUpdate()->first() ?? $order;

            $existing = Ticket::where('order_id', $locked->id)->count();
            if ($existing > 0) {
                return $existing;
            }

            $issued = 0;
            foreach ($locked->items as $item) {
                $tier = TicketTier::where('id', $item->ticket_tier_id)->lockForUpdate()->first();
                $inventory = TicketInventory::where('ticket_tier_id', $item->ticket_tier_id)->lockForUpdate()->first();

                for ($i = 0; $i < $item->quantity; $i++) {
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
                        'qr_code_generated_at' => now(),
                        'qr_code_expires_at' => now()->addDays((int) env('QR_CODE_EXPIRY_DAYS', 30)),
                    ]);
                    $issued++;
                }

                if ($tier) {
                    $tier->increment('sold_count', $item->quantity);
                }
                // Pricing-window quantity was reserved at order creation
                // (price lock point), so fulfilment must NOT increment it
                // again. Only a line whose reservation was released and
                // somehow reached fulfilment without the webhook/
                // reconciliation re-reserve guard is claimed here; if the
                // window is exhausted the paid tickets still issue and the
                // shortfall is logged rather than overselling the count.
                if (! empty($item->pricing_window_id) && ! $item->pricing_window_reserved) {
                    $window = \App\Features\Pricing\Models\PricingWindow::withTrashed()
                        ->find($item->pricing_window_id);
                    if ($window && $window->incrementSold((int) $item->quantity)) {
                        $item->update(['pricing_window_reserved' => true]);
                    } else {
                        \Illuminate\Support\Facades\Log::warning(
                            'OrderFulfilmentService: pricing window quantity exhausted for paid order item',
                            ['order_id' => $locked->id, 'order_item_id' => $item->id, 'pricing_window_id' => $item->pricing_window_id]
                        );
                    }
                }
                if ($inventory) {
                    $inventory->increment('total_sold', $item->quantity);
                }
                if ($locked->event_id) {
                    $metric = AnalyticsEventsMetric::where('event_id', $locked->event_id)->first();
                    if ($metric) {
                        $metric->update([
                            'total_tickets_sold' => $metric->total_tickets_sold + $item->quantity,
                            'last_updated_at' => now(),
                        ]);
                    }
                }
            }

            return $issued;
        });
    }
}

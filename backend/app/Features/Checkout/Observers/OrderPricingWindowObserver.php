<?php

namespace App\Features\Checkout\Observers;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Services\TierInventoryReservationService;
use App\Features\Pricing\Services\EffectivePricingService;

/**
 * Releases pricing-window and tier-inventory reservations when an order reaches a
 * terminal non-paid state or is fully refunded/charged back. Centralised
 * here so every transition path (webhook failure/refund, checkout gateway
 * failure, saved-method failure, expiry job, payment/refund
 * reconciliation, refund job) releases exactly once — the service claim
 * is idempotent, so duplicate transitions are harmless.
 *
 * Partial refunds deliberately keep the reservation: the remaining
 * tickets stay valid and there is no per-ticket window allocation to
 * release against. Mass query-builder status updates bypass model
 * events; ExpirePendingOrders therefore updates models individually.
 */
class OrderPricingWindowObserver
{
    private const RELEASE_STATUSES = [
        'failed', 'abandoned', 'expired', 'cancelled', 'refunded', 'chargeback',
    ];

    public function updated(Order $order): void
    {
        if (! $order->wasChanged('status')) {
            return;
        }

        if (in_array($order->status, self::RELEASE_STATUSES, true)) {
            app(EffectivePricingService::class)->releaseOrder($order);
            // Tier inventory was reserved at order creation; freeing it
            // here covers every terminal path exactly once (flag claim).
            app(TierInventoryReservationService::class)->releaseOrder($order);
        }
    }
}

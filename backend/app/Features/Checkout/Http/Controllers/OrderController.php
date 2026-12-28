<?php

namespace App\Features\Checkout\Http\Controllers;

use App\Features\Checkout\Http\Resources\OrderResource;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Services\OrderFulfilmentService;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

class OrderController extends Controller
{
    /**
     * GET /api/orders/{orderId} - order confirmation / polling data.
     * A non-UUID id is a 404, never a Postgres uuid-cast 500. A pending
     * order is verified directly with the gateway here (auto-poll and
     * manual status check both land on this endpoint; prod has no
     * queue worker for the webhook job), and a completed order
     * missing tickets is healed, so polling always converges.
     */
    public function show(Request $request, string $orderId)
    {
        if (! Str::isUuid($orderId)) {
            abort(404);
        }

        $order = Order::where('id', $orderId)
            ->where('user_id', $request->user()->id)
            ->firstOrFail();

        $order = app(\App\Features\Checkout\Services\PendingPaymentVerificationService::class)
            ->verifyIfPending($order);

        app(OrderFulfilmentService::class)->healIfNeeded($order);

        $order->load(['items.ticketTier', 'tickets', 'event', 'payments']);

        return new OrderResource($order);
    }
}

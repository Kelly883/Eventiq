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
     * A non-UUID id is a 404, never a Postgres uuid-cast 500. A completed
     * order missing tickets is healed here so polling converges.
     */
    public function show(Request $request, string $orderId)
    {
        if (! Str::isUuid($orderId)) {
            abort(404);
        }

        $order = Order::where('id', $orderId)
            ->where('user_id', $request->user()->id)
            ->firstOrFail();

        app(OrderFulfilmentService::class)->healIfNeeded($order);

        $order->load(['items.ticketTier', 'tickets', 'event', 'payments']);

        return new OrderResource($order);
    }
}

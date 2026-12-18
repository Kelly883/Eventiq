<?php

namespace App\Features\Checkout\Http\Controllers;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Http\Controllers\Controller;
use App\Models\TicketTier;
use App\Features\Inventory\Models\TicketInventory;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Illuminate\Validation\ValidationException;

class CheckoutController extends Controller
{
    public function __construct(
        private PaystackService $paystack,
        private FlutterwaveService $flutterwave,
        private \App\Services\FraudScorer $fraudScorer,
    ) {
    }

    /**
     * POST /api/checkout/create-payment-intent
     *
     * Creates a pending order, then initializes the transaction with the
     * chosen gateway (paystack|flutterwave). Returns whatever the gateway
     * needs the frontend to redirect to / initialize its popup with -
     * there's no Stripe-style client_secret here, since Paystack returns
     * an authorization_url + access_code and Flutterwave returns a link.
     */
    public function createPaymentIntent(Request $request)
    {
        $validated = $request->validate([
            'event_id' => ['required', 'integer', 'exists:events,id'],
            'gateway' => ['required_without:payment_method_id', 'nullable', 'in:paystack,flutterwave'],
            // Saved method: amount is derived from the order total
            // server-side; ownership + chargeability enforced below.
            'payment_method_id' => ['nullable', 'uuid'],
            'save_payment_method' => ['nullable', 'boolean'],
            'items' => ['required', 'array', 'min:1'],
            'items.*.ticket_tier_id' => ['required', 'integer'],
            'items.*.quantity' => ['required', 'integer', 'min:1'],
            // Optional idempotency key to prevent duplicate payment intent creation
            // on network retry or double-click. If provided and an order with this
            // key already exists for this user, return the existing order.
            'idempotency_key' => ['nullable', 'string', 'max:255'],
        ]);

        $user = $request->user();

        $savedMethod = null;
        if (! empty($validated['payment_method_id'])) {
            $savedMethod = \App\Features\Payment\Models\PaymentMethod::forUser($user->id)
                ->whereKey($validated['payment_method_id'])->first();
            if (! $savedMethod) {
                throw ValidationException::withMessages([
                    'payment_method_id' => 'Payment method not found.',
                ]);
            }
            if (! empty($validated['gateway']) && $validated['gateway'] !== $savedMethod->gateway->value) {
                throw ValidationException::withMessages([
                    'gateway' => 'Gateway does not match the saved payment method.',
                ]);
            }
            $validated['gateway'] = $savedMethod->gateway->value;
        }

        // Idempotency: check if this key was already used by this user
        if (!empty($validated['idempotency_key'])) {
            $existingOrder = Order::where('user_id', $user->id)
                ->where('idempotency_key', $validated['idempotency_key'])
                ->where('status', 'pending')
                ->first();

            if ($existingOrder) {
                return response()->json([
                    'order_id' => $existingOrder->id,
                    'reference' => $existingOrder->payment_intent_id,
                    'gateway' => $existingOrder->payment_gateway,
                    'gateway_data' => null,
                    'idempotent' => true,
                ]);
            }
        }

        $reference = 'ord_' . Str::uuid();

        // Fraud scoring: simple rules-based check before creating order.
        // Amount is estimated from cart items (recomputed server-side below).
        $estimatedAmount = 0;
        foreach ($validated['items'] as $item) {
            $tier = TicketTier::find($item['ticket_tier_id']);
            if ($tier) {
                $estimatedAmount += $tier->getEffectivePrice() * ($item['quantity'] ?? 1);
            }
        }

        $fraudScore = $this->fraudScorer->score([
            'user_id' => $user->id,
            'email' => $user->email,
            'ip_address' => $request->ip(),
            'event_id' => $validated['event_id'],
            'amount' => $estimatedAmount,
        ]);

        Log::info('CheckoutController: Fraud score result', [
            'user_id' => $user->id,
            'order_reference' => $reference,
            'risk_level' => $fraudScore['risk_level'],
            'action' => $fraudScore['action'],
            'score' => $fraudScore['score'],
        ]);

        // HIGH RISK: Block the transaction entirely
        if ($fraudScore['action'] === 'review') {
            Log::warning('CheckoutController: High-risk transaction blocked', [
                'user_id' => $user->id,
                'order_reference' => $reference,
                'fraud_score' => $fraudScore,
            ]);

            return response()->json([
                'message' => 'Transaction blocked due to suspicious activity. Please contact support.',
                'reason' => 'high_risk',
                'risk_score' => $fraudScore['score'],
                'risk_level' => $fraudScore['risk_level'],
                'flags' => $fraudScore['flags'],
            ], 403);
        }

        // MEDIUM RISK: Allow but flag for additional verification
        $requiresVerification = $fraudScore['action'] === 'monitor';

        if ($requiresVerification) {
            Log::info('CheckoutController: Medium-risk transaction requires verification', [
                'user_id' => $user->id,
                'order_reference' => $reference,
                'fraud_score' => $fraudScore,
            ]);
        }

        [$order, $total] = DB::transaction(function () use ($user, $validated, $reference) {
            // Re-verify prices/availability server-side - never trust amounts
            // the client sends, even if CartController::verify was already
            // called earlier in the flow (data can go stale between calls).
            // Lock all affected rows in one batch to reduce per-item lock queries.
            $requestedItems = collect($validated['items'])
                ->groupBy('ticket_tier_id')
                ->map(fn ($items) => (int) collect($items)->sum('quantity'));

            $tierIds = $requestedItems->keys()->map(fn ($id) => (int) $id)->values()->all();

            $tiers = TicketTier::whereIn('id', $tierIds)
                ->lockForUpdate()
                ->get()
                ->keyBy('id');

            if ($tiers->count() !== count($tierIds)) {
                throw ValidationException::withMessages([
                    'items' => 'One or more selected ticket tiers no longer exist.',
                ]);
            }

            $inventories = TicketInventory::whereIn('ticket_tier_id', $tierIds)
                ->lockForUpdate()
                ->get()
                ->keyBy('ticket_tier_id');

            $lineItems = [];
            $total = 0;

            foreach ($requestedItems as $tierId => $quantity) {
                $tier = $tiers->get((int) $tierId);
                $inventory = $inventories->get((int) $tierId);

                // Calculate real-time available count: quantity - sold_count (DB-level enforcement)
                $availableCount = $tier->quantity !== null
                    ? (int) $tier->quantity - (int) $tier->sold_count
                    : null;

                // Fallback to TicketInventory.remaining if no quantity set on the tier itself
                $remaining = $availableCount ?? $inventory?->remaining ?? $tier->capacity;

                if ($remaining < $quantity) {
                    throw ValidationException::withMessages([
                        'items' => "Only {$remaining} left for {$tier->name}, requested {$quantity}.",
                    ]);
                }

                // Enforce max_per_customer limit
                if ($tier->max_per_customer !== null && $quantity > $tier->max_per_customer) {
                    throw ValidationException::withMessages([
                        'items' => "You can purchase at most {$tier->max_per_customer} tickets for {$tier->name}.",
                    ]);
                }

                // Pricing precedence: active pricing window > early-bird
                // > base (EffectivePricingService). A winning window's
                // quantity is reserved atomically here, at order creation,
                // because the price locks now; if it was exhausted before
                // the reservation landed the line re-prices to the next
                // applicable price — window quantity is never oversold.
                $quote = app(\App\Features\Pricing\Services\EffectivePricingService::class)
                    ->resolveAndReserve($tier, $quantity);
                $unitPrice = $quote['price'];

                $lineItems[] = [
                    'tier' => $tier,
                    'quantity' => $quantity,
                    'unit_price' => $unitPrice,
                    'pricing_window_id' => $quote['window']?->id,
                    'pricing_window_reserved' => $quote['reserved'],
                ];
                $total += $unitPrice * $quantity;
            }

            $order = Order::create([
                'user_id' => $user->id,
                'event_id' => $validated['event_id'],
                'status' => 'pending',
                'total_amount' => $total,
                'currency' => config('payment.currency', 'NGN'),
                'payment_gateway' => $validated['gateway'],
                'payment_intent_id' => $reference,
                'ip_address' => request()->ip(),
                'idempotency_key' => $validated['idempotency_key'] ?? null,
                'save_payment_method' => (bool) ($validated['save_payment_method'] ?? false),
            ]);

            foreach ($lineItems as $line) {
                OrderItem::create([
                    'order_id' => $order->id,
                    'ticket_tier_id' => $line['tier']->id,
                    'quantity' => $line['quantity'],
                    'unit_price' => $line['unit_price'],
                    'pricing_window_id' => $line['pricing_window_id'],
                    'pricing_window_reserved' => $line['pricing_window_reserved'],
                ]);
            }

            return [$order, $total];
        });

        if ($savedMethod) {
            try {
                $charge = app(\App\Features\Payment\Services\SavedPaymentMethodChargeService::class)->charge(
                    $user, $savedMethod, (int) round($total * 100), $order->currency,
                    $reference, $order, $validated['idempotency_key'] ?? null
                );
            } catch (ValidationException $e) {
                $order->update(['status' => 'failed']);
                throw $e;
            }

            if ($charge['status'] === 'success') {
                $order->update(['status' => 'completed']);
                app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->fulfil($order);
                \App\Features\Delivery\Jobs\SendTicketDeliveryJob::dispatch('email', [
                    'to' => $user->email,
                    'subject' => 'Your tickets for ' . ($order->event->title ?? 'your event'),
                    'body' => "Thanks for your purchase! Your tickets are ready - view them in your dashboard.",
                ]);
            } elseif ($charge['status'] === 'failed') {
                $order->update(['status' => 'failed']);
            }

            return response()->json([
                'order_id' => $order->id,
                'payment_id' => $charge['payment']->id,
                'reference' => $reference,
                'gateway' => $validated['gateway'],
                'saved_payment_method' => true,
                'charge_status' => $charge['status'],
                'requires_action' => $charge['requires_action'],
                'action' => $charge['action'],
                'message' => $charge['message'],
                'requires_additional_verification' => $requiresVerification,
            ], $charge['status'] === 'failed' ? 402 : 200);
        }

        $gatewayService = $validated['gateway'] === 'paystack' ? $this->paystack : $this->flutterwave;

        try {
            $gatewayData = $gatewayService->initializeTransaction([
                'email' => $user->email,
                'amount' => $total,
                'reference' => $reference,
                'callback_url' => rtrim(config('app.frontend_url'), '/') . '/checkout/callback?' . http_build_query([
                    'orderId' => $order->id,
                ]),
                'metadata' => ['order_id' => $order->id],
            ]);
        } catch (\Throwable $e) {
            // Gateway call failed - mark the order failed rather than
            // leaving it stuck 'pending' forever with no way forward.
            $order->update(['status' => 'failed']);
            Log::error('CheckoutController: gateway initialization failed for order ' . $order->id . ': ' . $e->getMessage());

            return response()->json(['message' => 'Unable to initialize payment. Please try again.'], 502);
        }

        Payment::create([
            'order_id' => $order->id,
            'user_id' => $user->id,
            'event_id' => $order->event_id,
            'payment_intent_id' => $reference,
            'gateway_reference' => $reference,
            'amount' => $total,
            'currency' => $order->currency,
            'status' => 'pending',
            'gateway' => $validated['gateway'],
            'gateway_response' => $gatewayData,
        ]);

        return response()->json([
            'order_id' => $order->id,
            'reference' => $reference,
            'gateway' => $validated['gateway'],
            'gateway_data' => $gatewayData,
            'requires_additional_verification' => $requiresVerification,
        ]);
    }
}

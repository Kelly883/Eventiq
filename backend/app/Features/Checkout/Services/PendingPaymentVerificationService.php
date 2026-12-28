<?php

namespace App\Features\Checkout\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Concerns\CompletesVerifiedPayment;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * Verify-on-poll for pending orders (prod 2026-12-28, ord_f91b96b3…).
 *
 * The deployed topology has no queue worker and the gateway
 * callback_url points at the frontend, so neither the queued webhook
 * job nor the backend callback could ever fulfil a paid order — the
 * confirmation page polled GET /orders/{id} forever and the manual
 * "check status" button checked nothing. This service makes that
 * poll real: a pending order (or completed order whose payment was
 * never marked success) is verified directly with the gateway and
 * completed through the same exact-money, idempotent path as the
 * webhook jobs. Unknown/pending/mismatched stays pending, never
 * failed — the gateway may still settle.
 */
class PendingPaymentVerificationService
{
    use CompletesVerifiedPayment;

    public function __construct(
        private PaystackService $paystack,
        private FlutterwaveService $flutterwave,
    ) {
    }

    public function verifyIfPending(Order $order): Order
    {
        $payment = Payment::where('order_id', $order->id)
            ->orderByDesc('created_at')->first();
        if (! $payment) {
            return $order;
        }
        $paymentStatus = $payment->status?->value ?? (string) $payment->status;
        $needsVerify = $order->status === 'pending'
            || ($order->status === 'completed' && $paymentStatus !== 'success'
                && ! in_array($paymentStatus, ['refunded', 'partially_refunded', 'charged_back', 'refund_pending'], true));
        if (! $needsVerify) {
            return $order;
        }

        $gateway = strtolower((string) ($order->payment_gateway
            ?: ($payment->gateway?->value ?? $payment->gateway)));
        $reference = (string) ($order->payment_intent_id
            ?: ($payment->gateway_reference ?? $payment->payment_intent_id ?? ''));
        if (! in_array($gateway, ['paystack', 'flutterwave'], true) || $reference === '') {
            return $order;
        }

        // Frontend polls every 3s; verify with the gateway at most
        // once per 10s per order. Cache failure must not block
        // verification (order-show rate limit still bounds abuse).
        try {
            if (! Cache::add('payment-verify:' . $order->id, 1, 10)) {
                return $order;
            }
        } catch (\Throwable) {
            // fail open to verification
        }

        try {
            $verification = $gateway === 'paystack'
                ? $this->paystack->verifyTransaction($reference)
                : ($payment->gateway_transaction_id
                    ? $this->flutterwave->verifyTransaction((string) $payment->gateway_transaction_id)
                    : $this->flutterwave->verifyByReference($reference));
            $verification = is_array($verification) ? $verification : [];
        } catch (\Throwable $e) {
            // Gateway unreachable / not-yet-known reference: stay
            // pending, next poll retries. Never 500 the poll.
            Log::warning('PendingPaymentVerification: gateway verify failed', [
                'order_id' => $order->id, 'gateway' => $gateway,
                'reference' => $reference, 'error' => $e->getMessage(),
            ]);

            return $order;
        }

        $status = GatewayVerification::status($gateway, $verification);
        if ($status === 'success') {
            $mismatch = GatewayVerification::mismatchReason(
                $gateway, $verification, $reference,
                (float) $payment->amount, (string) ($payment->currency ?? 'NGN'), $gateway,
            );
            if ($mismatch !== null) {
                Log::error('PendingPaymentVerification: verification mismatch', [
                    'order_id' => $order->id, 'gateway' => $gateway,
                    'reference' => $reference, 'reason' => $mismatch,
                ]);

                return $order; // not proven paid at the exact amount
            }
        }

        $wasPending = $order->status === 'pending';
        try {
            $completed = $this->applyVerifiedWebhookStatus(
                $gateway,
                $gateway === 'paystack' ? $this->paystack : $this->flutterwave,
                $payment, $order, $verification, $status, $reference, '',
            );
        } catch (\Throwable $e) {
            // Completion failure leaves payment non-success; poll /
            // webhook redelivery / reconciliation heal idempotently.
            Log::error('PendingPaymentVerification: completion failed', [
                'order_id' => $order->id, 'gateway' => $gateway,
                'reference' => $reference, 'error' => $e->getMessage(),
            ]);

            return $order->fresh() ?? $order;
        }

        if ($status === 'success' && $completed && $wasPending) {
            $fresh = Order::find($order->id);
            if ($fresh?->save_payment_method && $fresh->user) {
                try {
                    app(\App\Features\Payment\Services\PaymentMethodCaptureService::class)
                        ->capture($fresh->user, $gateway, $verification, $fresh->id);
                } catch (\Throwable $e) {
                    Log::warning('PendingPaymentVerification: method capture failed', [
                        'order_id' => $order->id, 'error' => $e->getMessage(),
                    ]);
                }
            }
            $this->dispatchPaymentConfirmation($order->id);
        }

        return $order->fresh() ?? $order;
    }
}

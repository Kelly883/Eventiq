<?php

namespace App\Features\Payment\Jobs;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Services\GatewayVerification;
use App\Features\Payment\Concerns\CompletesVerifiedPayment;
use App\Features\Payment\Services\PaystackService;
use App\Services\PaymentGatewayService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;

class ProcessPaystackWebhookJob implements ShouldQueue
{
    use CompletesVerifiedPayment, Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public $tries = 5;
    public $backoff = [60, 120, 300, 600];
    public $timeout = 120;

    public function __construct(public array $payload)
    {
        $this->onQueue(config('queue.payment_webhook_queue', 'default'));
    }

    public function handle(PaystackService $paystack): void
    {
        // Refund/dispute events must NEVER fall through to the
        // verify-and-heal success path below (the transaction still
        // verifies as success; healing would re-fulfil a refunded
        // order). Apply them through the shared refund service.
        $eventType = (string) ($this->payload['event'] ?? $this->payload['type'] ?? '');
        if (\App\Features\Checkout\Services\RefundWebhookService::isRefundEvent($eventType)) {
            $reference = \App\Features\Checkout\Services\RefundWebhookService::reference($this->payload, 'paystack');
            $order = $reference ? Order::where('payment_intent_id', $reference)->first() : null;
            if (! $order) {
                $gatewayTxId = \App\Features\Checkout\Services\RefundWebhookService::gatewayTransactionId($this->payload, 'paystack');
                $orderId = $gatewayTxId
                    ? Payment::where('gateway', 'paystack')->where('gateway_transaction_id', $gatewayTxId)->value('order_id')
                    : null;
                $order = $orderId ? Order::find($orderId) : null;
            }
            if (! $order) {
                Log::warning('ProcessPaystackWebhookJob refund event for unknown order', ['event' => $eventType]);
                return;
            }
            if ($order->payment_gateway && strtolower((string) $order->payment_gateway) !== 'paystack') {
                Log::warning('ProcessPaystackWebhookJob refund event gateway mismatch', ['order_id' => $order->id]);
                return;
            }
            app(\App\Features\Checkout\Services\RefundWebhookService::class)
                ->handle($order, $this->payload, 'paystack', $eventType);
            return;
        }

        $reference = (string) data_get($this->payload, 'data.reference', '');
        if ($reference === '') {
            Log::warning('ProcessPaystackWebhookJob skipped - missing transaction reference');
            return;
        }

        $payment = Payment::query()->where('gateway_reference', $reference)->first();
        if (! $payment) {
            Log::warning('ProcessPaystackWebhookJob skipped - payment not found', ['reference' => $reference]);
            return;
        }

        $rawId = data_get($this->payload, 'data.id');
        $webhookEventId = $rawId !== null && $rawId !== '' ? 'paystack:'.$rawId : '';
        $paymentStatus = $payment->status?->value ?? (string) $payment->status;
        $order = $payment->order_id ? Order::find($payment->order_id) : null;

        if (in_array($paymentStatus, ['refunded', 'partially_refunded', 'charged_back'], true)) {
            return;
        }
        if ($order && in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
            return;
        }
        if ($paymentStatus === 'success' && $order?->status === 'completed') {
            if (! Payment::where('order_id', $order->id)->where('status', 'refund_pending')->exists()) {
                app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->healIfNeeded($order);
            }
            return;
        }
        if ($paymentStatus === 'success' && ! $order) {
            return;
        }
        // A success payment on a non-completed order (legacy stuck
        // state / crash) falls through and is healed below instead of
        // being early-returned forever. Same-event redelivery is safe:
        // completion is transactional and idempotent.
        if ($order && $order->payment_gateway && strtolower((string) $order->payment_gateway) !== 'paystack') {
            Log::warning('ProcessPaystackWebhookJob gateway mismatch for order', ['order_id' => $order->id]);
            return;
        }

        try {
            $verification = $paystack->verifyTransaction($reference);
            $verification = is_array($verification) ? $verification : [];
        } catch (\Throwable $e) {
            // Throw so the queue retries; silently returning would drop
            // a paid order on a transient gateway error.
            Log::error('ProcessPaystackWebhookJob verification failed: ' . $e->getMessage(), ['reference' => $reference]);
            throw $e;
        }

        $status = GatewayVerification::status('paystack', $verification);

        if ($status === 'success') {
            $mismatch = GatewayVerification::mismatchReason(
                'paystack', $verification, $reference,
                (float) $payment->amount, (string) ($payment->currency ?? 'NGN'), 'paystack',
            );
            if ($mismatch !== null) {
                Log::error('ProcessPaystackWebhookJob verification mismatch: ' . $mismatch, ['reference' => $reference]);
                if ($order && in_array($order->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)) {
                    // Money arrived for an order we will not fulfil at
                    // that amount/reference: refund what arrived.
                    app(PaymentGatewayService::class)->refundLatePayment(
                        $order, $payment, 'paystack',
                        (string) (GatewayVerification::transactionId($verification) ?? $payment->gateway_transaction_id ?? $reference),
                        GatewayVerification::amountMajor('paystack', $verification) ?? (float) $payment->amount,
                        'Order expired before payment completed - automatic full refund',
                        $verification,
                        $webhookEventId !== '' ? $webhookEventId : null,
                        $paystack,
                    );
                }
                return;
            }
        }

        $completed = $this->applyVerifiedWebhookStatus(
            'paystack', $paystack, $payment, $order, $verification, $status, $reference, $webhookEventId
        );

        if ($status === 'success' && $completed) {
            $order = Order::find($payment->order_id);
            if ($order?->save_payment_method && $order->user) {
                app(\App\Features\Payment\Services\PaymentMethodCaptureService::class)
                    ->capture($order->user, 'paystack', $verification, $order->id);
            }
            $this->dispatchPaymentConfirmation($payment->order_id);
        }
    }
}

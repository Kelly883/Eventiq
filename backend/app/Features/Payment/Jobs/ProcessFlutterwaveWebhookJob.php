<?php

namespace App\Features\Payment\Jobs;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Services\GatewayVerification;
use App\Features\Payment\Concerns\CompletesVerifiedPayment;
use App\Features\Payment\Services\FlutterwaveService;
use App\Services\PaymentGatewayService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;

class ProcessFlutterwaveWebhookJob implements ShouldQueue
{
    use CompletesVerifiedPayment, Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public $tries = 5;
    public $backoff = [60, 120, 300, 600];
    public $timeout = 120;

    public function __construct(public array $payload)
    {
        $this->onQueue(config('queue.payment_webhook_queue', 'default'));
    }

    public function handle(FlutterwaveService $flutterwave): void
    {
        // Refund/dispute events must NEVER fall through to the
        // verify-and-heal success path below (the transaction still
        // verifies as success; healing would re-fulfil a refunded
        // order). Apply them through the shared refund service.
        $eventType = (string) ($this->payload['event'] ?? $this->payload['type'] ?? '');
        if (\App\Features\Checkout\Services\RefundWebhookService::isRefundEvent($eventType)) {
            $reference = \App\Features\Checkout\Services\RefundWebhookService::reference($this->payload, 'flutterwave');
            $order = $reference ? Order::where('payment_intent_id', $reference)->first() : null;
            if (! $order) {
                $gatewayTxId = \App\Features\Checkout\Services\RefundWebhookService::gatewayTransactionId($this->payload, 'flutterwave');
                $orderId = $gatewayTxId
                    ? Payment::where('gateway', 'flutterwave')->where('gateway_transaction_id', $gatewayTxId)->value('order_id')
                    : null;
                $order = $orderId ? Order::find($orderId) : null;
            }
            if (! $order) {
                Log::warning('ProcessFlutterwaveWebhookJob refund event for unknown order', ['event' => $eventType]);
                return;
            }
            if ($order->payment_gateway && strtolower((string) $order->payment_gateway) !== 'flutterwave') {
                Log::warning('ProcessFlutterwaveWebhookJob refund event gateway mismatch', ['order_id' => $order->id]);
                return;
            }
            app(\App\Features\Checkout\Services\RefundWebhookService::class)
                ->handle($order, $this->payload, 'flutterwave', $eventType);
            return;
        }

        $reference = (string) (data_get($this->payload, 'data.tx_ref')
            ?? data_get($this->payload, 'txRef')
            ?? '');
        if ($reference === '') {
            Log::warning('ProcessFlutterwaveWebhookJob skipped - missing transaction reference');
            return;
        }

        $payment = Payment::query()->where('gateway_reference', $reference)->first();
        if (! $payment) {
            Log::warning('ProcessFlutterwaveWebhookJob skipped - payment not found', ['reference' => $reference]);
            return;
        }

        $rawId = data_get($this->payload, 'data.id') ?? data_get($this->payload, 'id');
        $webhookEventId = $rawId !== null && $rawId !== '' ? 'flutterwave:'.$rawId : '';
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
        if ($order && $order->payment_gateway && strtolower((string) $order->payment_gateway) !== 'flutterwave') {
            Log::warning('ProcessFlutterwaveWebhookJob gateway mismatch for order', ['order_id' => $order->id]);
            return;
        }

        try {
            $transactionId = (string) (data_get($this->payload, 'data.id') ?? data_get($this->payload, 'id') ?? '');
            $verification = $transactionId !== ''
                ? $flutterwave->verifyTransaction($transactionId)
                : $flutterwave->verifyByReference($reference);
            $verification = is_array($verification) ? $verification : [];
        } catch (\Throwable $e) {
            // Throw so the queue retries; silently returning would drop
            // a paid order on a transient gateway error.
            Log::error('ProcessFlutterwaveWebhookJob verification failed: ' . $e->getMessage(), ['reference' => $reference]);
            throw $e;
        }

        $status = GatewayVerification::status('flutterwave', $verification);

        if ($status === 'success') {
            $mismatch = GatewayVerification::mismatchReason(
                'flutterwave', $verification, $reference,
                (float) $payment->amount, (string) ($payment->currency ?? 'NGN'), 'flutterwave',
            );
            if ($mismatch !== null) {
                Log::error('ProcessFlutterwaveWebhookJob verification mismatch: ' . $mismatch, ['reference' => $reference]);
                if ($order && in_array($order->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)) {
                    // Money arrived for an order we will not fulfil at
                    // that amount/reference: refund what arrived.
                    app(PaymentGatewayService::class)->refundLatePayment(
                        $order, $payment, 'flutterwave',
                        (string) (GatewayVerification::transactionId($verification) ?? $payment->gateway_transaction_id ?? ''),
                        GatewayVerification::amountMajor('flutterwave', $verification) ?? (float) $payment->amount,
                        'Order expired before payment completed - automatic full refund',
                        $verification,
                        $webhookEventId !== '' ? $webhookEventId : null,
                        $flutterwave,
                    );
                }
                return;
            }
        }

        $completed = $this->applyVerifiedWebhookStatus(
            'flutterwave', $flutterwave, $payment, $order, $verification, $status, $reference, $webhookEventId
        );

        if ($status === 'success' && $completed) {
            $order = Order::find($payment->order_id);
            if ($order?->save_payment_method && $order->user) {
                app(\App\Features\Payment\Services\PaymentMethodCaptureService::class)
                    ->capture($order->user, 'flutterwave', $verification, $order->id);
            }
            $this->dispatchPaymentConfirmation($payment->order_id);
        }
    }
}

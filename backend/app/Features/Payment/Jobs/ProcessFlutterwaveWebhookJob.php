<?php

namespace App\Features\Payment\Jobs;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Models\Transaction;
use App\Features\Payment\Services\FlutterwaveService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

class ProcessFlutterwaveWebhookJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public function __construct(public array $payload)
    {
        $this->onQueue(config('queue.payment_webhook_queue', 'default'));
    }

    public function handle(FlutterwaveService $flutterwave): void
    {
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

        $webhookEventId = (string) (data_get($this->payload, 'data.id')
            ?? data_get($this->payload, 'id')
            ?? '');
        if ($webhookEventId !== '' && $payment->webhook_event_id === $webhookEventId) {
            return;
        }

        $paymentStatus = $payment->status?->value ?? (string) $payment->status;
        if (in_array($paymentStatus, ['success', 'refunded', 'partially_refunded', 'charged_back'], true)) {
            $existingOrder = $payment->order_id ? Order::find($payment->order_id) : null;
            if ($existingOrder && $existingOrder->status === 'completed') {
                app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->healIfNeeded($existingOrder);
            }
            return;
        }
        $order = $payment->order_id ? Order::find($payment->order_id) : null;
        if ($order && in_array($order->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
            return;
        }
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
            Log::error('ProcessFlutterwaveWebhookJob verification failed: ' . $e->getMessage(), ['reference' => $reference]);
            return;
        }

        $rawStatus = (string) data_get(\App\Features\Checkout\Services\GatewayVerification::data($verification), 'status', '');
        $status = \App\Features\Checkout\Services\GatewayVerification::status('flutterwave', $verification);

        if ($status === 'success') {
            $mismatch = \App\Features\Checkout\Services\GatewayVerification::mismatchReason(
                'flutterwave', $verification, $reference,
                (float) $payment->amount, (string) ($payment->currency ?? 'NGN'), 'flutterwave',
            );
            if ($mismatch !== null) {
                Log::error('ProcessFlutterwaveWebhookJob verification mismatch: ' . $mismatch, ['reference' => $reference]);
                return;
            }
        }

        $payment->update([
            'status' => $status,
            'gateway_response' => $verification,
            'gateway_transaction_id' => \App\Features\Checkout\Services\GatewayVerification::transactionId($verification)
                ?? $payment->gateway_transaction_id,
            'paid_at' => $status === 'success' ? ($payment->paid_at ?? now()) : $payment->paid_at,
            'webhook_event_id' => $webhookEventId,
        ]);

        $transaction = Transaction::where('reference', $reference)
            ->where('gateway', PaymentGateway::FLUTTERWAVE)
            ->first();

        if ($transaction) {
            $transaction->update([
                'user_id' => $payment->user_id,
                'organizer_id' => $payment->organizer_id,
                'order_id' => $payment->order_id,
                'event_id' => $payment->event_id,
                'ticket_id' => $payment->ticket_id,
                'gateway_transaction_id' => $payment->gateway_transaction_id,
                'gateway_reference' => $reference,
                'amount' => $payment->amount,
                'currency' => $payment->currency,
                'status' => $status,
                'payment_channel' => $payment->payment_channel,
                'customer_email' => $payment->customer_email,
                'customer_code' => $payment->customer_code,
                'authorization_code' => $payment->authorization_code,
                'authorization_type' => $payment->authorization_type,
                'fees' => $payment->fees ?? 0,
                'net_amount' => $payment->net_amount ?? 0,
                'refunded_amount' => $payment->refunded_amount ?? 0,
                'refund_reference' => $payment->refund_reference,
                'is_fully_refunded' => $payment->is_fully_refunded,
                'paid_at' => $status === 'success' ? now() : null,
                'last_error' => $status === 'failed' ? $rawStatus : null,
                'gateway_response' => $verification,
                'webhook_event_id' => $webhookEventId,
                'webhook_idempotency_key' => $webhookEventId ?: md5($reference . $status . now()),
                'attempts' => $transaction->attempts + 1,
            ]);
        } else {
            Transaction::create([
                'reference' => $reference,
                'gateway' => PaymentGateway::FLUTTERWAVE,
                'user_id' => $payment->user_id,
                'organizer_id' => $payment->organizer_id,
                'order_id' => $payment->order_id,
                'event_id' => $payment->event_id,
                'ticket_id' => $payment->ticket_id,
                'gateway_transaction_id' => $payment->gateway_transaction_id,
                'gateway_reference' => $reference,
                'amount' => $payment->amount,
                'currency' => $payment->currency,
                'status' => $status,
                'payment_channel' => $payment->payment_channel,
                'customer_email' => $payment->customer_email,
                'customer_code' => $payment->customer_code,
                'authorization_code' => $payment->authorization_code,
                'authorization_type' => $payment->authorization_type,
                'fees' => $payment->fees ?? 0,
                'net_amount' => $payment->net_amount ?? 0,
                'refunded_amount' => $payment->refunded_amount ?? 0,
                'refund_reference' => $payment->refund_reference,
                'is_fully_refunded' => $payment->is_fully_refunded,
                'paid_at' => $status === 'success' ? now() : null,
                'last_error' => $status === 'failed' ? $rawStatus : null,
                'gateway_response' => $verification,
                'webhook_event_id' => $webhookEventId,
                'webhook_idempotency_key' => $webhookEventId ?: md5($reference . $status . now()),
                'attempts' => 1,
            ]);
        }

        if ($order) {
            DB::transaction(function () use ($order, $status) {
                $locked = Order::whereKey($order->id)->lockForUpdate()->first() ?? $order;
                if (in_array($locked->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
                    return;
                }
                if ($status === 'success') {
                    if (in_array($locked->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)) {
                        $inventory = app(\App\Features\Checkout\Services\TierInventoryReservationService::class);
                        $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
                        if (! $inventory->reReserveOrder($locked) || ! $pricing->reReserveOrder($locked)) {
                            Log::error('Webhook job: late payment inventory exhausted, manual refund required', ['order_id' => $locked->id]);
                            return;
                        }
                    }
                    if ($locked->status !== 'completed') {
                        $locked->update(['status' => 'completed']);
                    }
                    app(\App\Features\Checkout\Services\OrderFulfilmentService::class)->fulfil($locked->fresh());
                } elseif ($status !== 'pending' && $locked->status === 'pending') {
                    $locked->update(['status' => $status === 'abandoned' ? 'abandoned' : 'failed']);
                }
            });
        }

        if ($status === 'success') {
            $order = Order::find($payment->order_id);
            if (! $order || $order->status !== 'completed') {
                return;
            }
            if ($order?->save_payment_method && $order->user) {
                app(\App\Features\Payment\Services\PaymentMethodCaptureService::class)
                    ->capture($order->user, 'flutterwave', $verification);
            }
            SendPaymentConfirmationJob::dispatch($payment->order_id);
        }
    }
}

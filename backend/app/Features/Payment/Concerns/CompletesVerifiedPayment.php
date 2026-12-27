<?php

namespace App\Features\Payment\Concerns;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Services\GatewayVerification;
use App\Features\Payment\Contracts\PaymentGatewayContract;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Models\Transaction;
use App\Services\PaymentGatewayService;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Shared completion logic for the Paystack/Flutterwave webhook jobs
 * and payment callbacks.
 *
 * Ordering invariant: a payment is NEVER marked success before its
 * order is completed and fulfilled. Payment, order, tickets and the
 * Transaction row move in ONE database transaction; if fulfilment
 * throws, everything rolls back, the payment stays non-success, and
 * the job retry reprocesses from a clean state. (Previously the jobs
 * marked payment+transaction success first, so a fulfilment failure
 * or late-payment inventory exhaustion stranded a "successful"
 * payment on an uncompleted order, and redelivery early-returned on
 * the success status.)
 *
 * Late payment (order expired/failed/abandoned/cancelled before the
 * money landed): re-reserve inventory + pricing window under lock,
 * or automatically refund in full through the exactly-once gateway
 * refund protocol. A failed auto-refund throws so the queue retries
 * and reconciles the persisted intent — never a silent
 * "manual refund required" log with the customer's money kept.
 */
trait CompletesVerifiedPayment
{
    /**
     * Apply a verified gateway status. Returns true when the order is
     * completed (caller may capture payment method / send
     * confirmation), false otherwise.
     */
    protected function applyVerifiedWebhookStatus(
        string $gateway,
        PaymentGatewayContract $client,
        Payment $payment,
        ?Order $order,
        array $verification,
        string $status,
        string $reference,
        string $webhookEventId,
    ): bool {
        if ($status === 'success' && $order) {
            try {
                return DB::transaction(function () use ($gateway, $payment, $order, $verification, $reference, $webhookEventId) {
                    $locked = Order::whereKey($order->id)->lockForUpdate()->first() ?? $order;

                    if (in_array($locked->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
                        return false; // terminal money state wins
                    }

                    // An in-flight refund (refund_pending, any
                    // intent) must win over fulfilment: completing
                    // here would hand out tickets AND the money.
                    $lockedPayment = Payment::whereKey($payment->id)->lockForUpdate()->first();
                    if ($lockedPayment
                        && in_array($lockedPayment->status?->value ?? (string) $lockedPayment->status,
                            ['refund_pending', 'refunded', 'partially_refunded', 'charged_back'], true)) {
                        return false;
                    }

                    if ($locked->status !== 'completed') {
                        if (in_array($locked->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)) {
                            // A late auto-refund in flight must win
                            // over fulfilment (tickets AND money).
                            if ($this->lateRefundInFlight($locked)) {
                                throw new \RuntimeException('late_refund_in_flight');
                            }
                            $inventory = app(\App\Features\Checkout\Services\TierInventoryReservationService::class);
                            $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
                            if (! $inventory->reReserveOrder($locked) || ! $pricing->reReserveOrder($locked)) {
                                // Throwing rolls back any partial
                                // re-reservation; caller refunds.
                                throw new \RuntimeException('inventory_no_longer_available');
                            }
                        }
                        $locked->update(['status' => 'completed']);
                    }

                    // Fulfil first, then mark the money success — all
                    // inside this transaction, so a fulfilment failure
                    // leaves no success marker behind.
                    app(\App\Features\Checkout\Services\OrderFulfilmentService::class)
                        ->fulfil($locked->fresh());

                    $lockedPayment = $this->markPaymentSuccess($payment, $verification, $webhookEventId);
                    $this->upsertTransaction($gateway, $lockedPayment, $verification, 'success', $reference, $webhookEventId);

                    return true;
                });
            } catch (\RuntimeException $e) {
                if (! in_array($e->getMessage(), ['inventory_no_longer_available', 'late_refund_in_flight'], true)) {
                    throw $e;
                }
                Log::warning('Webhook job: late payment cannot be fulfilled, auto-refunding', [
                    'gateway' => $gateway,
                    'order_id' => $order->id,
                    'reason' => $e->getMessage(),
                ]);
                // Throws on refund failure → queue retry reconciles
                // the persisted intent instead of double-refunding.
                app(PaymentGatewayService::class)->refundLatePayment(
                    $order,
                    $payment->fresh() ?? $payment,
                    $gateway,
                    (string) (GatewayVerification::transactionId($verification)
                        ?? $payment->gateway_transaction_id
                        ?? ($gateway === 'paystack' ? $reference : '')),
                    (float) $payment->amount,
                    'Order expired before payment completed - automatic full refund',
                    $verification,
                    $webhookEventId !== '' ? $webhookEventId : null,
                    $client,
                );
                DB::transaction(function () use ($gateway, $payment, $verification, $reference, $webhookEventId) {
                    $this->upsertTransaction(
                        $gateway, $payment->fresh() ?? $payment, $verification,
                        'refunded', $reference, $webhookEventId
                    );
                });

                return false;
            }
        }

        // No order to complete, or a non-success status: payment and
        // Transaction row still move atomically, and never downgrade a
        // terminal money state.
        DB::transaction(function () use ($gateway, $payment, $order, $verification, $status, $reference, $webhookEventId) {
            if ($status !== 'success' && $status !== 'pending' && $order) {
                $locked = Order::whereKey($order->id)->lockForUpdate()->first();
                if ($locked && $locked->status === 'pending') {
                    $locked->update(['status' => $status === 'abandoned' ? 'abandoned' : 'failed']);
                }
            }

            $lockedPayment = Payment::whereKey($payment->id)->lockForUpdate()->first() ?? $payment;
            $current = $lockedPayment->status?->value ?? (string) $lockedPayment->status;

            if ($status === 'success' && $current !== 'refund_pending') {
                $lockedPayment = $this->markPaymentSuccess($lockedPayment, $verification, $webhookEventId);
            } elseif (! in_array($current, ['success', 'refunded', 'partially_refunded', 'charged_back', 'refund_pending'], true)) {
                $attrs = [
                    'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
                    'gateway_transaction_id' => GatewayVerification::transactionId($verification)
                        ?? $lockedPayment->gateway_transaction_id,
                    'webhook_event_id' => $webhookEventId !== '' ? $webhookEventId : $lockedPayment->webhook_event_id,
                ];
                if ($status !== 'pending') {
                    $attrs['status'] = $status;
                    if (Schema::hasColumn('payments', 'last_error')) {
                        $attrs['last_error'] = $status;
                    }
                }
                $lockedPayment->forceFill($attrs)->save();
            }

            $this->upsertTransaction($gateway, $lockedPayment, $verification, $status, $reference, $webhookEventId);
        });

        return false;
    }

    private function lateRefundInFlight(Order $order): bool
    {
        return Schema::hasColumn('payments', 'refund_reference')
            && Payment::where('order_id', $order->id)
                ->where('status', 'refund_pending')
                ->where('refund_reference', PaymentGatewayService::latePaymentReference((string) $order->id))
                ->exists();
    }

    private function markPaymentSuccess(Payment $payment, array $verification, string $webhookEventId): Payment
    {
        $locked = Payment::whereKey($payment->id)->lockForUpdate()->first() ?? $payment;
        $attrs = [
            'status' => 'success',
            'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
            'gateway_transaction_id' => GatewayVerification::transactionId($verification)
                ?? $locked->gateway_transaction_id,
            'webhook_event_id' => $webhookEventId !== '' ? $webhookEventId : $locked->webhook_event_id,
        ];
        if (Schema::hasColumn('payments', 'paid_at')) {
            $attrs['paid_at'] = $locked->paid_at ?? now();
        }
        if (Schema::hasColumn('payments', 'last_error')) {
            $attrs['last_error'] = null;
        }
        if (Schema::hasColumn('payments', 'action_type')) {
            $attrs['action_type'] = null;
        }
        $locked->forceFill($attrs)->save();

        return $locked;
    }

    private function upsertTransaction(
        string $gateway,
        Payment $payment,
        array $verification,
        string $status,
        string $reference,
        string $webhookEventId,
    ): void {
        $gatewayEnum = $gateway === 'flutterwave' ? PaymentGateway::FLUTTERWAVE : PaymentGateway::PAYSTACK;
        $transaction = Transaction::where('reference', $reference)
            ->where('gateway', $gatewayEnum)
            ->lockForUpdate()
            ->first();

        $rawStatus = (string) data_get(GatewayVerification::data($verification), 'status', '');
        $existingStatus = $transaction?->status?->value ?? (string) ($transaction?->status ?? '');
        // Never downgrade a terminal transaction row on a stale
        // pending/failed event; refund transitions from success are
        // legitimate forward moves.
        $effectiveStatus = in_array($existingStatus, ['success', 'refunded', 'partially_refunded', 'charged_back'], true)
            && in_array($status, ['pending', 'failed', 'abandoned'], true)
            ? $existingStatus
            : $status;

        $attrs = [
            'user_id' => $payment->user_id,
            'organizer_id' => $payment->organizer_id,
            'order_id' => $payment->order_id,
            'event_id' => $payment->event_id,
            'ticket_id' => $payment->ticket_id,
            'gateway_transaction_id' => $payment->gateway_transaction_id,
            'gateway_reference' => $reference,
            'amount' => $payment->amount,
            'currency' => $payment->currency,
            'status' => $effectiveStatus,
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
            'paid_at' => $effectiveStatus === 'success'
                ? ($transaction?->paid_at ?? $payment->paid_at ?? now())
                : $transaction?->paid_at,
            'last_error' => $effectiveStatus === 'failed' ? $rawStatus : null,
            'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
            'webhook_event_id' => $webhookEventId !== '' ? $webhookEventId : $transaction?->webhook_event_id,
            // Deterministic: retries of the same event/status must not
            // mint a fresh idempotency key.
            'webhook_idempotency_key' => $webhookEventId !== ''
                ? $webhookEventId
                : md5($reference . '|' . $effectiveStatus),
        ];

        if ($transaction) {
            $attrs['attempts'] = ((int) $transaction->attempts) + 1;
            $transaction->forceFill($attrs)->save();
        } else {
            Transaction::create($attrs + [
                'reference' => $reference,
                'gateway' => $gatewayEnum,
                'attempts' => 1,
            ]);
        }
    }
}

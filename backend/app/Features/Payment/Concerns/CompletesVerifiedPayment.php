<?php

namespace App\Features\Payment\Concerns;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Services\GatewayVerification;
use App\Features\Payment\Contracts\PaymentGatewayContract;
use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Models\Transaction;
use App\Services\PaymentGatewayService;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Shared completion logic for the Paystack/Flutterwave webhook jobs
 * and payment callbacks.
 *
 * Ordering invariant: a payment is NEVER marked success before its
 * order is completed and fulfilled. AUTOCOMMIT (prod 2026-12-28):
 * explicit multi-statement transactions abort server-side on the
 * Neon pooler (25P02) — checkout/publish removed them for the same
 * reason, and a paid order stranded pending when completion still
 * opened one. So every step is a single conditional UPDATE/INSERT:
 * order transitions pending/late -> completed only from those
 * states, fulfilment issues only the ticket shortfall under a
 * per-order cache lock, and the payment is marked success LAST.
 * A crash between steps leaves payment non-success on a completed
 * order, which poll/webhook redelivery/reconciliation heal
 * idempotently — never a "successful" payment without tickets.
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
        // Serialize completion per order (poll + webhook + callback
        // can race) with a cache lock instead of row locks inside an
        // explicit transaction (pooler 25P02). Model updates below
        // keep order/payment observers firing (reservation release,
        // confirmation inbox, dashboard cache).
        if ($order) {
            // Acquire FIRST, run second: a catch around lock->block()
            // would also catch exceptions from the completion itself
            // (e.g. fulfilment failure) and retry it unlocked,
            // double-running side effects (CI #847).
            $lock = null;
            try {
                $lock = \Illuminate\Support\Facades\Cache::lock('complete-order:' . $order->id, 30);
                $deadline = microtime(true) + 5;
                while (! $lock->acquire()) {
                    if (microtime(true) >= $deadline) {
                        throw new \Illuminate\Contracts\Cache\LockTimeoutException;
                    }
                    usleep(50_000);
                }
            } catch (\Illuminate\Contracts\Cache\LockTimeoutException $e) {
                throw $e; // caller retry/poll converges
            } catch (\Throwable $e) {
                // Lock store unavailable must not strand a paid order.
                Log::warning('CompletesVerifiedPayment: cache lock unavailable, completing unlocked', [
                    'order_id' => $order->id, 'error' => $e->getMessage(),
                ]);
                $lock = null;
            }

            try {
                return $this->applyVerifiedStatusLocked(
                    $gateway, $client, $payment, $order, $verification, $status, $reference, $webhookEventId
                );
            } finally {
                $lock?->release();
            }
        }

        return $this->applyVerifiedStatusLocked(
            $gateway, $client, $payment, $order, $verification, $status, $reference, $webhookEventId
        );
    }

    private function applyVerifiedStatusLocked(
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
                $fresh = Order::whereKey($order->id)->first() ?? $order;

                if (in_array($fresh->status, ['refunded', 'chargeback', 'partially_refunded'], true)) {
                    return false; // terminal money state wins
                }

                // An in-flight refund (refund_pending, any intent)
                // must win over fulfilment: completing here would
                // hand out tickets AND the money.
                $freshPayment = Payment::whereKey($payment->id)->first() ?? $payment;
                if (in_array($freshPayment->status?->value ?? (string) $freshPayment->status,
                    ['refund_pending', 'refunded', 'partially_refunded', 'charged_back'], true)) {
                    return false;
                }

                if ($fresh->status !== 'completed') {
                    // Audit #102/#104: event cancelled/deleted (or
                    // unpublished) while payment was in flight --
                    // do not issue tickets; auto-refund below.
                    if (! \App\Features\Payment\Support\EventCompletionGate::eventIsSaleable($fresh->event_id)) {
                        throw new \RuntimeException('event_no_longer_available');
                    }
                    if (in_array($fresh->status, ['expired', 'failed', 'abandoned', 'cancelled'], true)) {
                        // A late auto-refund in flight must win over
                        // fulfilment (tickets AND money).
                        if ($this->lateRefundInFlight($fresh)) {
                            throw new \RuntimeException('late_refund_in_flight');
                        }
                        $inventory = app(\App\Features\Checkout\Services\TierInventoryReservationService::class);
                        $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
                        if (! $inventory->reReserveOrder($fresh) || ! $pricing->reReserveOrder($fresh)) {
                            // reReserve compensates its own partial
                            // holds; caller refunds.
                            throw new \RuntimeException('inventory_no_longer_available');
                        }
                    }
                    if (! in_array($fresh->status, ['pending', 'expired', 'failed', 'abandoned', 'cancelled'], true)) {
                        return false; // a terminal transition won
                    }
                    $fresh->update(['status' => 'completed']);
                    if ($fresh->status !== 'completed') {
                        return false; // model guard blocked it
                    }
                }

                // Fulfil (shortfall-only, cache-locked) BEFORE
                // marking the money success: a fulfilment failure
                // leaves no success marker behind, and the next
                // poll/redelivery heals the shortfall.
                app(\App\Features\Checkout\Services\OrderFulfilmentService::class)
                    ->fulfil($fresh);

                $marked = $this->markPaymentSuccess($payment, $verification, $webhookEventId);
                $this->upsertTransaction($gateway, $marked, $verification, 'success', $reference, $webhookEventId);

                return true;
            } catch (\RuntimeException $e) {
                if (! in_array($e->getMessage(), ['inventory_no_longer_available', 'late_refund_in_flight', 'event_no_longer_available'], true)) {
                    throw $e;
                }
                Log::warning('Webhook job: late payment cannot be fulfilled, auto-refunding', [
                    'gateway' => $gateway,
                    'order_id' => $order->id,
                    'reason' => $e->getMessage(),
                ]);
                // Throws on refund failure -> caller retry reconciles
                // the persisted intent instead of double-refunding.
                app(PaymentGatewayService::class)->refundLatePayment(
                    $order,
                    $payment->fresh() ?? $payment,
                    $gateway,
                    (string) (GatewayVerification::transactionId($verification)
                        ?? $payment->gateway_transaction_id
                        ?? ($gateway === 'paystack' ? $reference : '')),
                    (float) $payment->amount,
                    $e->getMessage() === 'event_no_longer_available'
                        ? 'Event cancelled or removed before payment completed - automatic full refund'
                        : 'Order expired before payment completed - automatic full refund',
                    $verification,
                    $webhookEventId !== '' ? $webhookEventId : null,
                    $client,
                );
                $this->upsertTransaction(
                    $gateway, $payment->fresh() ?? $payment, $verification,
                    'refunded', $reference, $webhookEventId
                );

                return false;
            }
        }

        // No order to complete, or a non-success status: conditional
        // autocommit updates, never downgrading a terminal money state.
        if ($status !== 'success' && $status !== 'pending' && $order) {
            $freshOrder = Order::whereKey($order->id)->first();
            if ($freshOrder && $freshOrder->status === 'pending') {
                // Model update: observer releases reservations.
                $freshOrder->update(['status' => $status === 'abandoned' ? 'abandoned' : 'failed']);
            }
        }

        $freshPayment = Payment::whereKey($payment->id)->first() ?? $payment;
        $current = $freshPayment->status?->value ?? (string) $freshPayment->status;

        if ($status === 'success' && $current !== 'refund_pending') {
            $freshPayment = $this->markPaymentSuccess($freshPayment, $verification, $webhookEventId);
        } elseif (! in_array($current, ['success', 'refunded', 'partially_refunded', 'charged_back', 'refund_pending'], true)) {
            $attrs = [
                'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
                'gateway_transaction_id' => GatewayVerification::transactionId($verification)
                    ?? $freshPayment->gateway_transaction_id,
                'webhook_event_id' => $webhookEventId !== '' ? $webhookEventId : $freshPayment->webhook_event_id,
            ];
            if ($status !== 'pending') {
                $attrs['status'] = $status;
                if (Schema::hasColumn('payments', 'last_error')) {
                    $attrs['last_error'] = $status;
                }
            }
            $freshPayment->forceFill($attrs)->save();
        }

        $this->upsertTransaction($gateway, $freshPayment, $verification, $status, $reference, $webhookEventId);

        return false;
    }

    /**
     * Confirmation inbox/email must not strand in the queue when prod
     * has no worker: run it inline, fall back to queued dispatch.
     */
    protected function dispatchPaymentConfirmation($orderId): void
    {
        try {
            \App\Features\Payment\Jobs\SendPaymentConfirmationJob::dispatchSync($orderId);
        } catch (\Throwable $e) {
            Log::warning('Payment confirmation inline send failed; queueing', [
                'order_id' => $orderId, 'error' => $e->getMessage(),
            ]);
            \App\Features\Payment\Jobs\SendPaymentConfirmationJob::dispatch($orderId);
        }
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
        $fresh = Payment::whereKey($payment->id)->first() ?? $payment;
        $attrs = [
            'status' => 'success',
            'gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($verification),
            'gateway_transaction_id' => GatewayVerification::transactionId($verification)
                ?? $fresh->gateway_transaction_id,
            'webhook_event_id' => $webhookEventId !== '' ? $webhookEventId : $fresh->webhook_event_id,
        ];
        if (Schema::hasColumn('payments', 'paid_at')) {
            $attrs['paid_at'] = $fresh->paid_at ?? now();
        }
        if (Schema::hasColumn('payments', 'last_error')) {
            $attrs['last_error'] = null;
        }
        if (Schema::hasColumn('payments', 'action_type')) {
            $attrs['action_type'] = null;
        }
        // Buyer / method / fees / net from the VERIFIED gateway
        // payload. Nothing populated these before, so admin
        // payments showed Buyer/Method blank and Net 0 for every
        // real payment. Only fill blanks (a redelivery must not
        // rewrite recorded money), only from bounded numeric /
        // allowlisted-shape values, fees never above the amount.
        $data = GatewayVerification::data($verification);
        $gatewayName = strtolower((string) ($fresh->gateway?->value ?? $fresh->gateway ?? ''));
        $email = data_get($data, 'customer.email');
        if (! $fresh->customer_email && is_string($email)
            && filter_var(trim($email), FILTER_VALIDATE_EMAIL)) {
            $attrs['customer_email'] = trim($email);
        }
        $channel = $data['channel'] ?? data_get($data, 'authorization.channel')
            ?? $data['payment_type'] ?? null;
        if (is_string($channel) && preg_match('/^[A-Za-z0-9 _-]{1,50}$/', trim($channel))) {
            $method = str_replace([' ', '-'], '_', strtolower(trim($channel)));
            if (! $fresh->payment_channel) {
                $attrs['payment_channel'] = $method;
            }
            if (! $fresh->payment_method) {
                $attrs['payment_method'] = $method;
            }
        }
        $fees = null;
        if ($gatewayName === 'paystack' && is_numeric($data['fees'] ?? null)) {
            $fees = bcdiv((string) $data['fees'], '100', 2); // kobo -> major
        } elseif ($gatewayName === 'flutterwave'
            && (is_numeric($data['app_fee'] ?? null) || is_numeric($data['merchant_fee'] ?? null))) {
            $fees = bcadd((string) ($data['app_fee'] ?? 0), (string) ($data['merchant_fee'] ?? 0), 2);
        }
        $amount = bcadd((string) $fresh->amount, '0', 2);
        if ($fees !== null && bccomp($fees, '0', 2) >= 0 && bccomp($fees, $amount, 2) <= 0) {
            if ($fresh->fees === null) {
                $attrs['fees'] = $fees;
            }
            if ($fresh->net_amount === null) {
                $attrs['net_amount'] = bcsub($amount, (string) ($attrs['fees'] ?? $fresh->fees), 2);
            }
        }
        // A refund intent/terminal state must never be overwritten
        // with success (checked on the fresh read under the
        // per-order completion lock).
        if (! in_array($fresh->status?->value ?? (string) $fresh->status,
            ['refund_pending', 'refunded', 'partially_refunded', 'charged_back'], true)) {
            $fresh->forceFill($attrs)->save();
        }

        return $fresh;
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
            // Payments seeded/created without a user still belong to
            // the order's user; guest orders stay null (the ledger
            // column is nullable for exactly that case).
            'user_id' => $payment->user_id
                ?? ($payment->order_id
                    ? Order::whereKey($payment->order_id)->value('user_id')
                    : null),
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
            try {
                Transaction::create($attrs + [
                    'reference' => $reference,
                    'gateway' => $gatewayEnum,
                    'attempts' => 1,
                ]);
            } catch (\Illuminate\Database\UniqueConstraintViolationException $e) {
                // Concurrent completion won the unique(reference,
                // gateway) race: update its row instead of failing
                // a paid order. ONLY unique violations land here —
                // any other QueryException rethrows untouched, since
                // querying again inside a poisoned Postgres
                // transaction would mask the primary error as 25P02.
                $winner = Transaction::where('reference', $reference)
                    ->where('gateway', $gatewayEnum)->first();
                if (! $winner) {
                    throw $e;
                }
                $attrs['attempts'] = ((int) $winner->attempts) + 1;
                $winner->forceFill($attrs)->save();
            }
        }
    }
}

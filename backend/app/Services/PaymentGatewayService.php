<?php

namespace App\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Contracts\PaymentGatewayContract;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Abstracts Paystack/Flutterwave for refunds and payouts (organizer
 * settlements) through PaymentGatewayContract. Adding a third gateway
 * later: implement the contract, add one line to resolveGateway() -
 * nothing else in this class changes. Retargeted from the original
 * Stripe/PayPal-based PRD spec per project direction.
 *
 * Refund double-spend protection (crash window): every gateway refund
 * carries a DETERMINISTIC reference derived from the refund intent
 * (refund request id / late-payment order id). The intent — reference,
 * amount, gateway transaction — is persisted on the payment (and the
 * refund request) BEFORE the gateway call, inside a per-reference
 * cache lock. A retry that finds a pre-existing intent first
 * reconciles against the gateway's refund list
 * (findRefundByReference): if the gateway already created the refund
 * (we crashed after it accepted, before recording the result), that
 * refund is adopted and NO second refund is issued. Only a definitive
 * "no such refund" answer allows a fresh call, with the same
 * reference (Paystack enforces its uniqueness; Flutterwave matches it
 * in comments). If reconciliation itself fails, we throw and issue
 * nothing — fail closed, retry later.
 */
class PaymentGatewayService
{
    public function __construct(
        private PaystackService $paystack,
        private FlutterwaveService $flutterwave,
    ) {
    }

    private function resolveGateway(string $gateway): PaymentGatewayContract
    {
        return match (strtolower($gateway)) {
            'paystack' => $this->paystack,
            'flutterwave' => $this->flutterwave,
            default => throw new \InvalidArgumentException("Unknown payment gateway: {$gateway}"),
        };
    }

    /** Deterministic gateway refund reference for an approved refund request. */
    public static function refundRequestReference(string $refundRequestId): string
    {
        return 'rfnd-' . $refundRequestId;
    }

    /** Deterministic gateway refund reference for a late-payment auto-refund. */
    public static function latePaymentReference(string $orderId): string
    {
        return 'late-' . $orderId;
    }

    /**
     * Processes a refund for an approved RefundRequest: looks up which
     * gateway/reference the original order was paid through, calls that
     * gateway's refund API exactly once per intent (see class doc), and
     * records the result on the refund request
     * (payment_gateway_refund_id / payment_gateway_response) and the
     * funding payment (refunded_amount / refund_reference).
     */
    public function processRefund(string $refundRequestId): array
    {
        $refundRequest = RefundRequest::with('ticket.order')->findOrFail($refundRequestId);

        // Only original-payment-method refunds may execute at the
        // gateway. Store credit / alternative methods have no
        // implementation; executing them here would silently turn
        // them into a gateway refund to the original card.
        $method = $refundRequest->refund_method instanceof \BackedEnum
            ? $refundRequest->refund_method->value
            : (string) ($refundRequest->refund_method ?? '');
        if ($method !== '' && $method !== \App\Features\Refunds\Enums\RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value) {
            throw new \RuntimeException(
                "Refund request {$refundRequestId}: refund method '{$method}' is not supported for gateway processing; "
                .'only original_payment_method refunds can be processed.'
            );
        }

        // Already recorded at the gateway (crash after finalize, before
        // the job marked the request completed): never refund again.
        if ($refundRequest->payment_gateway_refund_id) {
            $stored = $refundRequest->payment_gateway_response;

            return is_array($stored) && $stored !== []
                ? $stored
                : ['id' => $refundRequest->payment_gateway_refund_id];
        }

        $order = $refundRequest->ticket?->order ?? $refundRequest->order;

        if (! $order) {
            throw new \RuntimeException("Refund request {$refundRequestId}: no order found for the associated ticket.");
        }

        if (! $order->payment_gateway) {
            throw new \RuntimeException("Refund request {$refundRequestId}: order has no payment gateway.");
        }

        $amount = (float) ($refundRequest->approved_amount ?? $refundRequest->refund_amount ?? $refundRequest->requested_amount ?? 0);
        if ($amount <= 0) {
            throw new \RuntimeException("Refund request {$refundRequestId}: refund amount must be greater than zero.");
        }

        $reference = self::refundRequestReference((string) $refundRequest->id);

        // The funding payment: prefer the one recorded on the request,
        // then a successful attempt, then any attempt carrying this
        // intent / a gateway transaction. (After a full-refund finalize
        // the payment is no longer 'success', so a success-only lookup
        // would miss it on retry and lose the intent marker.)
        $payment = $this->fundingPayment($refundRequest, $order, $reference);

        $gatewayTransactionId = $payment?->gateway_transaction_id
            ?? $order->gateway_transaction_id
            ?? $payment?->payment_intent_id
            ?? $order->payment_intent_id;

        if (! $gatewayTransactionId) {
            throw new \RuntimeException("Refund request {$refundRequestId}: no gateway transaction identifier found.");
        }

        $reason = $refundRequest->reason instanceof \BackedEnum
            ? $refundRequest->reason->value
            : (string) ($refundRequest->reason ?? '');

        // Serialize refunds for the same order across the cap check,
        // the gateway call and finalize: two refund requests for
        // different tickets on one order must not both pass the
        // cumulative cap against the same pre-refund total. (The
        // per-reference lock inside executeGatewayRefund only
        // serializes retries of the SAME request.)
        $orderLock = Cache::lock('refund-cap:order:' . $order->id, 180);

        return $orderLock->block(45, function () use (
            $refundRequest, $order, $payment, $amount, $reason, $reference, $gatewayTransactionId
        ) {
            $this->assertCumulativeRefundCap($refundRequest, $order, $payment, $amount);

            $result = $this->executeGatewayRefund(
                gateway: (string) $order->payment_gateway,
                gatewayTransactionId: (string) $gatewayTransactionId,
                amount: $amount,
                reason: $reason,
                reference: $reference,
                payment: $payment,
                refundRequest: $refundRequest,
            );

            $this->finalizeRefundRequest($refundRequest, $order, $payment, $amount, $reason, $reference, $result);

            return $result;
        });
    }

    /**
     * Cumulative refund cap: completed + in-flight (approved /
     * processing / failed-retryable) refund requests for the order,
     * plus gateway-only refunds already recorded on the payment
     * (refunded_amount beyond completed requests — e.g. a dashboard
     * refund or chargeback), plus this request, may never exceed
     * what was actually paid. The same cap applies per ticket
     * against the ticket's paid amount, so one ticket cannot be
     * refunded twice just because the order total is larger.
     * Caller must hold the per-order lock (see processRefund).
     */
    private function assertCumulativeRefundCap(
        RefundRequest $refundRequest,
        Order $order,
        ?Payment $payment,
        float $amount,
    ): void {
        $paidAmount = $payment && (float) $payment->amount > 0
            ? (float) $payment->amount
            : (float) ($order->total_amount ?? 0);
        if ($paidAmount <= 0) {
            throw new \RuntimeException(
                "Refund request {$refundRequest->id}: cannot verify cumulative refund cap, paid amount unknown."
            );
        }

        $committedStatuses = ['completed', 'approved', 'processing', 'failed'];
        // Match by order_id, and by ticket for legacy rows whose
        // order_id was never backfilled.
        $orderTicketIds = DB::table('tickets')->where('order_id', $order->id)->pluck('id')->all();
        $others = RefundRequest::where(function ($q) use ($order, $orderTicketIds) {
                $q->where('order_id', $order->id);
                if ($orderTicketIds !== []) {
                    $q->orWhereIn('ticket_id', $orderTicketIds);
                }
            })
            ->where('id', '!=', $refundRequest->id)
            ->whereIn('status', $committedStatuses)
            ->get(['id', 'ticket_id', 'status', 'approved_amount', 'refund_amount', 'requested_amount']);
        $requestAmount = fn ($r) => (float) ($r->approved_amount ?? $r->refund_amount ?? $r->requested_amount ?? 0);

        $committed = $others->sum($requestAmount);
        // Gateway-only money already out: recorded on the payment but
        // not represented by a completed refund request.
        $completedRequests = $others
            ->filter(fn ($r) => ($r->status?->value ?? (string) $r->status) === 'completed')
            ->sum($requestAmount);
        $freshPayment = $payment ? Payment::find($payment->id) : null;
        $gatewayOnly = max(0.0, (float) ($freshPayment?->refunded_amount ?? 0) - $completedRequests);

        // 1-kobo-per-refund rounding tolerance: per-ticket paid
        // amounts are rounded shares of the order total, so a
        // legitimate full refund of every ticket can sum a few
        // kobo over the paid amount.
        $toleranceKobo = $others->count() + 1;
        if ((int) round(($committed + $gatewayOnly + $amount) * 100)
            > (int) round($paidAmount * 100) + $toleranceKobo) {
            throw new \RuntimeException(
                "Refund request {$refundRequest->id}: cumulative refunds for order {$order->id} would exceed "
                ."the paid amount ({$paidAmount}); already committed "
                .round($committed + $gatewayOnly, 2).", this request {$amount}."
            );
        }

        $ticketPaid = (float) ($refundRequest->original_amount ?? 0);
        if ($refundRequest->ticket_id && $ticketPaid > 0) {
            $ticketCommitted = $others
                ->filter(fn ($r) => (string) $r->ticket_id === (string) $refundRequest->ticket_id)
                ->sum($requestAmount);
            if ((int) round(($ticketCommitted + $amount) * 100) > (int) round($ticketPaid * 100) + 1) {
                throw new \RuntimeException(
                    "Refund request {$refundRequest->id}: cumulative refunds for ticket {$refundRequest->ticket_id} "
                    ."would exceed its paid amount ({$ticketPaid}); already committed "
                    .round($ticketCommitted, 2).", this request {$amount}."
                );
            }
        }
    }

    /**
     * Automatic full refund for money that arrived after the order
     * reached a terminal non-paid state and cannot be fulfilled
     * (late payment, inventory exhausted / verification mismatch).
     * Same intent-before-gateway + reconcile-on-retry protocol as
     * processRefund, keyed by the order. Finalizes order/payment as
     * refunded only after the gateway refund is confirmed; on failure
     * the payment stays refund_pending with the intent marker intact
     * and the exception propagates so the caller can retry
     * (webhook redelivery / queue retry) instead of silently keeping
     * the customer's money.
     */
    public function refundLatePayment(
        Order $order,
        ?Payment $payment,
        string $gateway,
        string $gatewayTransactionId,
        float $amount,
        string $reason,
        ?array $verification = null,
        ?string $webhookEventId = null,
        ?PaymentGatewayContract $client = null,
    ): array {
        if ($amount <= 0) {
            throw new \RuntimeException("Late-payment refund for order {$order->id}: amount must be greater than zero.");
        }
        if ($gatewayTransactionId === '') {
            throw new \RuntimeException("Late-payment refund for order {$order->id}: no gateway transaction identifier.");
        }

        $reference = self::latePaymentReference((string) $order->id);
        $payment ??= Payment::where('order_id', $order->id)->orderByDesc('created_at')->first();

        try {
            $result = $this->executeGatewayRefund(
                gateway: $gateway,
                gatewayTransactionId: $gatewayTransactionId,
                amount: $amount,
                reason: $reason,
                reference: $reference,
                payment: $payment,
                markPaymentRefundPending: true,
                client: $client,
            );
        } catch (\Throwable $e) {
            // Intent marker + refund_pending were persisted before the
            // call; make sure the pending state is visible even when
            // the failure was in reconciliation, then rethrow for retry.
            if ($payment) {
                Payment::whereKey($payment->id)
                    ->whereNotIn('status', ['refunded', 'partially_refunded', 'charged_back'])
                    ->update(['status' => 'refund_pending']);
            }
            throw $e;
        }

        // Autocommit conditional updates, no DB::transaction +
        // lockForUpdate + Schema probes (aborts SQLSTATE 25P02 on
        // the Neon pooler). The gateway refund already happened
        // exactly once above; these writes are idempotent on retry.
        \App\Support\AbortedConnectionGuard::clear('refund.late_payment_finalize');
        $freshOrder = Order::whereKey($order->id)->first() ?? $order;
        if (! in_array($freshOrder->status, ['completed', 'partially_refunded', 'chargeback'], true)) {
            Order::whereKey($order->id)
                ->whereNotIn('status', ['completed', 'partially_refunded', 'chargeback'])
                ->update(['status' => 'refunded', 'updated_at' => now()]);
        } else {
            // Refund issued but the order was concurrently completed:
            // tickets exist AND money went back. Surface loudly.
            Log::error('Late-payment refund issued for an order that is not refundable-state', [
                'order_id' => $freshOrder->id,
                'order_status' => $freshOrder->status,
                'refund_reference' => $reference,
            ]);
        }

        if ($payment) {
            $freshPayment = Payment::whereKey($payment->id)->first() ?? $payment;
            $attrs = [
                'status' => 'refunded',
                'refunded_amount' => $amount,
                'refunded_at' => now(),
                'refund_reason' => $reason,
                'is_fully_refunded' => true,
                'gateway_transaction_id' => $gatewayTransactionId ?: $freshPayment->gateway_transaction_id,
                'refund_reference' => $reference,
            ];
            if ($verification !== null) {
                $attrs['gateway_response'] = json_encode(\App\Features\Payment\Support\GatewayResponseRedactor::redact($verification));
            }
            if ($webhookEventId !== null && $webhookEventId !== '') {
                $attrs['webhook_event_id'] = $webhookEventId;
            }
            foreach (array_keys($attrs) as $col) {
                if (! Schema::hasColumn('payments', $col)) {
                    unset($attrs[$col]);
                }
            }
            $attrs['updated_at'] = now();
            Payment::whereKey($payment->id)->update($attrs);
        }

        return $result;
    }

    /**
     * The exactly-once gateway refund core. Persists the intent before
     * calling the gateway; reconciles a pre-existing intent against
     * the gateway before any fresh call. See class doc.
     */
    public function executeGatewayRefund(
        string $gateway,
        string $gatewayTransactionId,
        float $amount,
        string $reason,
        string $reference,
        ?Payment $payment = null,
        ?RefundRequest $refundRequest = null,
        bool $markPaymentRefundPending = false,
        ?PaymentGatewayContract $client = null,
    ): array {
        $gateway = strtolower($gateway);
        $client ??= $this->resolveGateway($gateway);

        // Serialize concurrent attempts for the same intent (duplicate
        // webhook deliveries / duplicate jobs). The DB intent +
        // gateway reconciliation below are the durable defense; the
        // lock closes the window where two processes both reconcile
        // (find nothing) before either creates the refund.
        $lock = Cache::lock('gateway-refund:' . $reference, 120);

        return $lock->block(45, function () use (
            $client, $gateway, $gatewayTransactionId, $amount, $reason,
            $reference, $payment, $refundRequest, $markPaymentRefundPending
        ) {
            // With nowhere to persist the intent (no payment / refund
            // request row), always reconcile first: a previous attempt
            // is indistinguishable from a first one.
            $preExistingIntent = ($payment === null && $refundRequest === null)
                || $this->persistRefundIntent(
                    $gateway, $gatewayTransactionId, $amount, $reason,
                    $reference, $payment, $refundRequest, $markPaymentRefundPending
                );

            if ($preExistingIntent) {
                // A previous attempt may have reached the gateway.
                // Reconcile first; a lookup failure throws (fail
                // closed) rather than risking a second refund.
                $existing = $client->findRefundByReference($gatewayTransactionId, $reference);
                if ($existing !== null) {
                    $adopted = $this->adoptableGatewayRefund($gateway, $existing, $amount, $reference);
                    if ($adopted !== null) {
                        Log::info('Gateway refund reconciled from pre-existing intent; not re-issuing', [
                            'gateway' => $gateway,
                            'refund_reference' => $reference,
                            'gateway_refund_id' => $adopted['id'] ?? $adopted['flw_ref'] ?? null,
                        ]);

                        return $adopted;
                    }
                    // The gateway refund for this intent definitively
                    // failed (money never moved). Its reference is
                    // burned at Paystack, so derive the next attempt's
                    // reference deterministically from the failed
                    // refund and persist it as the new intent.
                    $reference = $this->nextReferenceAfterFailure($reference, $existing);
                    $this->persistRefundIntent(
                        $gateway, $gatewayTransactionId, $amount, $reason,
                        $reference, $payment, $refundRequest, $markPaymentRefundPending,
                        force: true
                    );
                }
            }

            try {
                $result = $client->refund($gatewayTransactionId, $amount, $reason, $reference);
            } catch (\Throwable $e) {
                // Ambiguous outcome (timeout / 5xx / duplicate
                // reference): the refund may exist at the gateway.
                // One reconciliation attempt before giving up — if it
                // is there, adopt it; otherwise rethrow with the
                // intent intact for the retry path.
                try {
                    $existing = $client->findRefundByReference($gatewayTransactionId, $reference);
                } catch (\Throwable) {
                    $existing = null;
                }
                if ($existing !== null
                    && ($adopted = $this->adoptableGatewayRefund($gateway, $existing, $amount, $reference)) !== null) {
                    return $adopted;
                }
                Log::error('Gateway refund call failed; intent retained for reconciled retry', [
                    'gateway' => $gateway,
                    'refund_reference' => $reference,
                    'error' => $e->getMessage(),
                ]);
                throw $e;
            }

            return is_array($result) ? $result : ['id' => null, 'reference' => $reference];
        });
    }

    /**
     * Persist the refund intent BEFORE any gateway call. Returns true
     * when an intent for this exact reference already existed (a
     * previous attempt may have reached the gateway → reconcile).
     */
    private function persistRefundIntent(
        string $gateway,
        string $gatewayTransactionId,
        float $amount,
        string $reason,
        string $reference,
        ?Payment $payment,
        ?RefundRequest $refundRequest,
        bool $markPaymentRefundPending,
        bool $force = false,
    ): bool {
        // Autocommit, no DB::transaction + lockForUpdate + Schema
        // probes inside a transaction (aborts SQLSTATE 25P02 on
        // the Neon pooler). The per-reference cache lock in
        // executeGatewayRefund serializes the same intent; the
        // payment write below is conditional on the observed
        // refund_reference so a different in-flight intent on the
        // same payment cannot be clobbered by a race.
        \App\Support\AbortedConnectionGuard::clear('refund.persist_intent');
        $preExisting = false;
        $intent = [
            'reference' => $reference,
            'gateway' => $gateway,
            'gateway_transaction_id' => $gatewayTransactionId,
            'amount' => $amount,
            'state' => 'initiated',
            'initiated_at' => now()->toIso8601String(),
        ];

        if ($refundRequest) {
            $locked = RefundRequest::whereKey($refundRequest->id)->first() ?? $refundRequest;
            $response = is_array($locked->payment_gateway_response) ? $locked->payment_gateway_response : [];
            $prior = $response['refund_intent'] ?? null;
            if (is_array($prior) && ($prior['reference'] ?? null) === $reference) {
                $preExisting = true;
                $intent['initiated_at'] = $prior['initiated_at'] ?? $intent['initiated_at'];
                $intent['attempts'] = (int) ($prior['attempts'] ?? 1) + 1;
            }
            $response['refund_intent'] = $intent;
            $locked->forceFill(['payment_gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($response)])->save();
            $refundRequest->forceFill(['payment_gateway_response' => $locked->payment_gateway_response]);
        }

        if ($payment) {
            $lockedPayment = Payment::whereKey($payment->id)->first() ?? $payment;
            $hasReferenceColumn = Schema::hasColumn('payments', 'refund_reference');
            $current = $hasReferenceColumn ? $lockedPayment->refund_reference : null;

            // Secondary marker in gateway_response so the intent is
            // durable even on schemas without refund_reference.
            $gatewayResponse = is_array($lockedPayment->gateway_response)
                ? $lockedPayment->gateway_response : [];
            $priorIntent = $gatewayResponse['refund_intent'] ?? null;
            if (is_array($priorIntent) && ($priorIntent['reference'] ?? null) === $reference) {
                $preExisting = true;
            }

            if ($current === $reference) {
                $preExisting = true;
            } elseif ($current !== null && $current !== '' && ! $force) {
                // A different intent marker is on this payment. Only
                // overwrite it when that intent is finished;
                // clobbering an in-flight marker would orphan its
                // reconciliation and invite a double refund.
                if ($this->intentIsInFlight((string) $current, $lockedPayment)) {
                    throw new \RuntimeException(
                        "Payment {$lockedPayment->id} already has an in-flight refund intent ({$current}); refusing to start another."
                    );
                }
            }

            $attrs = [];
            if ($hasReferenceColumn) {
                $attrs['refund_reference'] = $reference;
            }
            if (Schema::hasColumn('payments', 'gateway_response')) {
                $gatewayResponse['refund_intent'] = $intent;
                $attrs['gateway_response'] = \App\Features\Payment\Support\GatewayResponseRedactor::redact($gatewayResponse);
            }
            if (Schema::hasColumn('payments', 'refund_reason')) {
                $attrs['refund_reason'] = $reason;
            }
            if ($markPaymentRefundPending
                && ! in_array($lockedPayment->status?->value ?? (string) $lockedPayment->status, ['refunded', 'partially_refunded', 'charged_back'], true)) {
                $attrs['status'] = 'refund_pending';
            }
            // Conditional on the observed marker: if another
            // intent claimed this payment since our read, do
            // not clobber it - fail closed for reconciliation.
            $claim = Payment::whereKey($lockedPayment->id);
            if ($hasReferenceColumn) {
                $claim = $current === null
                    ? $claim->whereNull('refund_reference')
                    : $claim->where('refund_reference', $current);
            }
            $writeAttrs = $attrs;
            if (isset($writeAttrs['gateway_response']) && is_array($writeAttrs['gateway_response'])) {
                $writeAttrs['gateway_response'] = json_encode($writeAttrs['gateway_response']);
            }
            $writeAttrs['updated_at'] = now();
            if ($claim->update($writeAttrs) !== 1) {
                throw new \RuntimeException(
                    "Payment {$lockedPayment->id} refund intent changed concurrently; refusing to start another."
                );
            }
            $payment->forceFill($attrs);
        }

        return $preExisting;
    }

    /** Is the marker currently on the payment an unfinished refund intent? */
    private function intentIsInFlight(string $marker, Payment $payment): bool
    {
        if (str_starts_with($marker, 'rfnd-')) {
            $other = RefundRequest::find(Str::after($marker, 'rfnd-'));
            if ($other) {
                return $other->payment_gateway_refund_id === null
                    && in_array($other->status?->value ?? (string) $other->status, ['approved', 'processing', 'failed'], true);
            }
        }
        if (str_starts_with($marker, 'late-')) {
            $status = $payment->status?->value ?? (string) $payment->status;

            return $status === 'refund_pending';
        }

        // Legacy marker (bare refund request id from the old code path).
        $other = RefundRequest::find($marker);
        if ($other) {
            return $other->payment_gateway_refund_id === null
                && in_array($other->status?->value ?? (string) $other->status, ['approved', 'processing', 'failed'], true);
        }

        return false;
    }

    /**
     * Decide whether a gateway refund found by reconciliation can be
     * adopted as this intent's result. Returns the record, or null
     * when it definitively failed (money never moved → a fresh attempt
     * under a derived reference is safe). Throws on amount mismatch:
     * adopting the wrong money movement is worse than retrying.
     */
    private function adoptableGatewayRefund(string $gateway, array $existing, float $amount, string $reference): ?array
    {
        $status = strtolower(trim((string) ($existing['status'] ?? '')));
        if (in_array($status, ['failed', 'cancelled', 'canceled', 'reversed'], true)) {
            return null;
        }
        // Audit #98 residual: this was a denylist -- any status not
        // listed above (unknown/empty/error/declined) was adopted
        // as a completed refund, suppressing the real one.
        // Allowlist known states only: completed, plus pending/
        // processing (refund committed at the gateway; adopting it
        // is what prevents a double refund on crash-retry).
        // Anything else fails closed (neither adopt nor re-issue)
        // so a later reconciliation can decide on settled state.
        if (! in_array($status, ['success', 'successful', 'completed', 'processed',
            'pending', 'processing'], true)) {
            throw new \RuntimeException(
                "Gateway refund for intent {$reference} has unrecognized status '"
                .($status === '' ? '(missing)' : $status)
                ."'; refusing to adopt or re-issue until it settles."
            );
        }

        $gatewayAmount = $gateway === 'paystack'
            ? (isset($existing['amount']) ? ((float) $existing['amount']) / 100 : null)
            : (isset($existing['amount_refunded']) ? (float) $existing['amount_refunded']
                : (isset($existing['amount']) ? (float) $existing['amount'] : null));

        // Audit #98: a matched refund with no readable amount cannot
        // be verified as this intent's money movement — fail closed
        // rather than adopting it and suppressing the real refund.
        if ($gatewayAmount === null) {
            throw new \RuntimeException(
                "Gateway refund for intent {$reference} has no amount to verify against {$amount}; refusing to adopt or re-issue."
            );
        }

        if ((int) round($gatewayAmount * 100) !== (int) round($amount * 100)) {
            throw new \RuntimeException(
                "Gateway refund for intent {$reference} is for {$gatewayAmount}, expected {$amount}; refusing to adopt or re-issue."
            );
        }

        return $existing;
    }

    private function nextReferenceAfterFailure(string $reference, array $failedRefund): string
    {
        $failedId = (string) ($failedRefund['id'] ?? $failedRefund['flw_ref'] ?? Str::random(8));

        return substr($reference, 0, 48) . '-' . substr(hash('sha256', $reference . '|' . $failedId), 0, 10);
    }

    private function fundingPayment(RefundRequest $refundRequest, Order $order, string $reference): ?Payment
    {
        if ($refundRequest->payment_id) {
            $byId = Payment::find($refundRequest->payment_id);
            if ($byId) {
                return $byId;
            }
        }

        $query = Payment::where('order_id', $order->id);
        if (Schema::hasColumn('payments', 'refund_reference')) {
            $byIntent = (clone $query)->where('refund_reference', $reference)->first();
            if ($byIntent) {
                return $byIntent;
            }
        }

        return $query
            ->orderByRaw("CASE WHEN status = 'success' THEN 0 ELSE 1 END")
            ->orderByDesc('created_at')
            ->first();
    }

    /**
     * Record a confirmed gateway refund on the refund request and the
     * funding payment, atomically and idempotently: the refunded_amount
     * increment happens only on the transition that first sets
     * payment_gateway_refund_id.
     */
    private function finalizeRefundRequest(
        RefundRequest $refundRequest,
        Order $order,
        ?Payment $payment,
        float $amount,
        string $reason,
        string $reference,
        array $result,
    ): void {
        // Autocommit conditional claims, no DB::transaction +
        // lockForUpdate + Schema probes inside a transaction
        // (aborts SQLSTATE 25P02 on the Neon pooler).
        \App\Support\AbortedConnectionGuard::clear('refund.finalize');
        $locked = RefundRequest::whereKey($refundRequest->id)->first() ?? $refundRequest;
        if ($locked->payment_gateway_refund_id) {
            return; // already finalized by a previous attempt
        }

        $response = is_array($result) ? $result : [];
        $prior = is_array($locked->payment_gateway_response) ? $locked->payment_gateway_response : [];
        if (isset($prior['refund_intent']) && is_array($prior['refund_intent'])) {
            $response['refund_intent'] = array_merge($prior['refund_intent'], [
                'state' => 'finalized',
                'finalized_at' => now()->toIso8601String(),
            ]);
        }

        $attrs = [
            'payment_gateway_refund_id' => $this->parseRefundId((string) $order->payment_gateway, $result)
                ?? $reference,
            'payment_gateway_response' => \App\Features\Payment\Support\GatewayResponseRedactor::redact($response),
        ];
        if (Schema::hasColumn('refund_requests', 'payment_id')) {
            $attrs['payment_id'] = $payment?->id ?? $locked->payment_id;
        }
        // Conditional claim: only the attempt that first sets
        // payment_gateway_refund_id proceeds to increment the
        // payment's refunded_amount - exactly once, no row lock.
        $claimAttrs = $attrs;
        $claimAttrs['payment_gateway_response'] = json_encode($claimAttrs['payment_gateway_response']);
        $claimAttrs['updated_at'] = now();
        $claimed = RefundRequest::whereKey($locked->id)
            ->whereNull('payment_gateway_refund_id')
            ->update($claimAttrs);
        if ($claimed !== 1) {
            return; // concurrent finalize won; it owns the increment
        }
        $refundRequest->forceFill($attrs);

        // Mark only the payment that funded this refund — not every
        // payment on the order (partial / multi-ticket orders).
        if ($payment) {
            $lockedPayment = Payment::whereKey($payment->id)->first() ?? $payment;
            // The refund webhook may have beaten this finalize
            // and already recorded a full refund: never count
            // the same money twice.
            $alreadyFullyRecorded = ($lockedPayment->status?->value ?? (string) $lockedPayment->status) === 'refunded'
                && (float) ($lockedPayment->refunded_amount ?? 0) >= (float) $lockedPayment->amount;
            $refundedTotal = $alreadyFullyRecorded
                ? (float) $lockedPayment->refunded_amount
                : round((float) ($lockedPayment->refunded_amount ?? 0) + $amount, 2);
            if ((float) $lockedPayment->amount > 0
                && (int) round($refundedTotal * 100) > (int) round(((float) $lockedPayment->amount) * 100)) {
                // Gateway already moved the money; never record
                // more refunded than was paid, and surface it.
                Log::error('Finalized refund exceeds paid amount; clamping refunded_amount', [
                    'refund_request_id' => $locked->id,
                    'payment_id' => $lockedPayment->id,
                    'paid_amount' => (float) $lockedPayment->amount,
                    'refunded_total' => $refundedTotal,
                ]);
                $refundedTotal = (float) $lockedPayment->amount;
            }
            $fullyRefunded = $refundedTotal >= (float) $lockedPayment->amount;
            // A partial refund MUST move the payment out of
            // 'success': leaving it there defeats the refund
            // webhook's own-refund guard (which keys on
            // refunded/partially_refunded), so the gateway's
            // confirmation webhook double-counted the refund.
            $currentStatus = $lockedPayment->status?->value ?? (string) $lockedPayment->status;
            $paymentAttrs = ['status' => $fullyRefunded
                ? 'refunded'
                : (in_array($currentStatus, ['charged_back', 'refunded'], true)
                    ? $currentStatus
                    : 'partially_refunded')];
            foreach ([
                'refunded_amount' => $refundedTotal,
                'is_fully_refunded' => $fullyRefunded,
                'refunded_at' => now(),
                'refund_reference' => $reference,
                'refund_reason' => $reason,
            ] as $col => $value) {
                if (Schema::hasColumn('payments', $col)) {
                    $paymentAttrs[$col] = $value;
                }
            }
            // Conditional on the observed refunded_amount so a
            // webhook recording the same refund concurrently
            // cannot be double-counted by this increment.
            $observedRefunded = $lockedPayment->refunded_amount;
            $paymentClaim = Payment::whereKey($lockedPayment->id);
            if (Schema::hasColumn('payments', 'refunded_amount')) {
                $paymentClaim = $observedRefunded === null
                    ? $paymentClaim->whereNull('refunded_amount')
                    : $paymentClaim->where('refunded_amount', $observedRefunded);
            }
            $paymentAttrs['updated_at'] = now();
            if ($paymentClaim->update($paymentAttrs) !== 1) {
                Log::warning('Refund finalize payment update lost a concurrent race; webhook/reconciliation owns the recorded total', [
                    'refund_request_id' => $locked->id,
                    'payment_id' => $lockedPayment->id,
                ]);
            }
        }
    }

    /**
     * Extracts the gateway's own refund identifier from its response
     * shape, which differs between Paystack and Flutterwave - the one
     * piece of gateway-specific knowledge that can't live behind the
     * shared interface, since the two APIs simply name this field
     * differently.
     */
    private function parseRefundId(string $gateway, array $response): ?string
    {
        $id = strtolower($gateway) === 'paystack'
            ? ($response['id'] ?? null)
            : ($response['flw_ref'] ?? $response['id'] ?? null);

        return $id !== null && $id !== '' ? (string) $id : null;
    }

    /**
     * Initiates a payout (organizer settlement) to a bank account.
     *
     * @param array $bankDetails Expected keys: account_number, bank_code
     *   (both gateways) / account_name (Paystack only, for its transfer-
     *   recipient step). See App\Features\Payment\Models\OrganizerPayoutMethod
     *   for where these are stored per-organizer.
     */
    public function initiatePayout(string $gateway, float $amount, array $bankDetails, string $narration = 'Payout', ?string $reference = null): array
    {
        // Deterministic reference supplied by the caller (persisted
        // before the attempt) so retries reconcile instead of paying
        // twice. Random only for legacy callers without one.
        $reference = $reference ?: 'pay_' . Str::uuid();

        return $this->resolveGateway($gateway)->transfer($amount, $bankDetails, $narration, $reference);
    }

    public function resolveBankAccount(string $gateway, string $accountNumber, string $bankCode): array
    {
        return $this->resolveGateway($gateway)->resolveBankAccount($accountNumber, $bankCode);
    }

    public function checkTransferStatus(string $gateway, string $transferReference): array
    {
        return $this->resolveGateway($gateway)->checkTransferStatus($transferReference);
    }
}

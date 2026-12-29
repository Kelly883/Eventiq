<?php

namespace App\Features\Checkout\Services;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Support\GatewayResponseRedactor;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Applies REAL gateway refund/chargeback webhook events:
 *
 *   Paystack:    refund.processed | refund.pending | refund.failed
 *                charge.dispute.create | .remind | .resolve
 *   Flutterwave: refund.completed
 *
 * (The previous controller matched invented names — charge.refund,
 * charge.dispute, refund.process — that neither gateway sends, so
 * real refund/dispute events fell through to the success path and
 * were swallowed by the completed-order early return.)
 *
 * Real payload shapes:
 *   Paystack refund:  data.{id, amount(kobo), status, reference?,
 *                     transaction_reference | transaction:{reference}}
 *   Paystack dispute: data.{id, refund_amount(kobo), status,
 *                     resolution?, transaction:{id, reference, amount}}
 *   Flutterwave:      data.{id, tx_id, flw_ref, amount_refunded,
 *                     status, comment?}  (no tx_ref: the order is
 *                     found via payments.gateway_transaction_id=tx_id)
 *
 * Fail-closed rules: a refund/dispute event with a missing or <=0
 * amount NEVER defaults to a full refund — it is logged/alerted and
 * ignored. Dedupe keys on gateway+event type+refund/dispute id, so a
 * refund sharing the original transaction id is not swallowed by the
 * charge.success dedupe, and refund.pending -> refund.processed for
 * the same refund id both apply.
 */
class RefundWebhookService
{
    public const EVENTS = [
        'refund.processed', 'refund.pending', 'refund.failed',
        'charge.dispute.create', 'charge.dispute.remind', 'charge.dispute.resolve',
        'refund.completed',
    ];

    public function __construct(private \App\Services\WebhookAlertService $alerts)
    {
    }

    public static function isRefundEvent(?string $eventType): bool
    {
        return in_array(strtolower((string) $eventType), self::EVENTS, true);
    }

    /** Our order reference from a refund/dispute payload, if it carries one. */
    public static function reference(array $payload, string $gateway): ?string
    {
        $candidates = $gateway === 'flutterwave'
            ? [data_get($payload, 'data.tx_ref'), data_get($payload, 'data.reference'), data_get($payload, 'txRef')]
            : [
                data_get($payload, 'data.transaction_reference'),
                data_get($payload, 'data.transaction.reference'),
                // Dispute payloads nest the transaction; a bare
                // data.reference on a refund event is the REFUND's
                // reference, not the order's — never use it here.
            ];

        foreach ($candidates as $candidate) {
            if (is_string($candidate) && $candidate !== '') {
                return $candidate;
            }
        }

        return null;
    }

    /** Gateway transaction id (Flutterwave tx_id / Paystack transaction.id). */
    public static function gatewayTransactionId(array $payload, string $gateway): ?string
    {
        $candidates = [
            data_get($payload, 'data.tx_id'),
            data_get($payload, 'data.transaction_id'),
            data_get($payload, 'data.transaction.id'),
        ];
        foreach ($candidates as $candidate) {
            if ($candidate !== null && $candidate !== '') {
                return (string) $candidate;
            }
        }

        return null;
    }

    /**
     * Dedupe identity: gateway + event type + refund/dispute id.
     * Distinct from the charge.success identity (bare transaction id),
     * so a refund for a transaction we already saw succeed applies.
     */
    public static function dedupeId(array $payload, string $gateway, string $eventType): ?string
    {
        $id = data_get($payload, 'data.id') ?? data_get($payload, 'data.flw_ref');
        if ($id === null || $id === '') {
            return null;
        }

        return $gateway . ':' . strtolower($eventType) . ':' . $id;
    }

    public static function alreadyProcessed(?string $dedupeId): bool
    {
        return $dedupeId !== null && Payment::where('webhook_event_id', $dedupeId)->exists();
    }

    /** Refund/dispute amount in major units, or null when absent/invalid. */
    public static function amountMajor(array $payload, string $gateway, string $eventType): ?float
    {
        if ($gateway === 'flutterwave') {
            $raw = data_get($payload, 'data.amount_refunded') ?? data_get($payload, 'data.amount');

            return is_numeric($raw) ? (float) $raw : null;
        }

        // Paystack reports minor units (kobo).
        $raw = str_contains(strtolower($eventType), 'dispute')
            ? (data_get($payload, 'data.refund_amount') ?? data_get($payload, 'data.transaction.amount'))
            : data_get($payload, 'data.amount');

        return is_numeric($raw) ? ((float) $raw) / 100 : null;
    }

    /** The refund's own reference (our deterministic intent reference, when we issued it). */
    private static function refundReference(array $payload, string $gateway): ?string
    {
        $ref = $gateway === 'flutterwave'
            ? (data_get($payload, 'data.comment') ?? data_get($payload, 'data.comments'))
            : data_get($payload, 'data.reference');

        return is_string($ref) && $ref !== '' ? (preg_split('/\s+/', trim($ref))[0] ?? null) : null; // Flutterwave comment = '<ref> <reason>'
    }

    public function handle(Order $order, array $payload, string $gateway, string $eventType): void
    {
        $eventType = strtolower($eventType);
        $dedupeId = self::dedupeId($payload, $gateway, $eventType);
        if ($dedupeId === null) {
            // Fail closed: without a refund/dispute id there is no
            // replay protection, and a redelivered partial refund
            // would increment refunded_amount on every replay.
            Log::error("RefundWebhook: {$eventType} for order {$order->id} missing dedupe id; ignoring");
            $this->alerts->alert('refund_event_missing_dedupe_id', 'Refund/dispute event without id ignored (fail closed)', [
                'gateway' => $gateway, 'order_id' => $order->id, 'event_type' => $eventType,
            ]);

            return;
        }
        if (self::alreadyProcessed($dedupeId)) {
            Log::info("RefundWebhook: duplicate {$eventType} ({$dedupeId}) for order {$order->id}, skipping");

            return;
        }

        DB::transaction(function () use ($order, $payload, $gateway, $eventType, $dedupeId) {
            // Re-fetch under lock and USE the fresh copy: guards must
            // read post-lock state, not a possibly-stale model.
            $order = Order::whereKey($order->id)->lockForUpdate()->first() ?? $order;

            $payment = $order->payments()
                ->where('gateway', $gateway)
                ->whereIn('status', ['success', 'partially_refunded', 'refund_pending', 'refunded', 'charged_back'])
                ->orderByRaw("CASE WHEN status IN ('success','partially_refunded','refund_pending') THEN 0 ELSE 1 END")
                ->orderByDesc('created_at')
                ->lockForUpdate()
                ->first();
            if (! $payment) {
                Log::warning("RefundWebhook: {$eventType} for order {$order->id} has no paid payment; ignoring");
                $this->alerts->alert('refund_event_without_payment', 'Refund/dispute event for order with no paid payment', [
                    'gateway' => $gateway, 'order_id' => $order->id, 'event_type' => $eventType,
                ]);

                return;
            }

            if ($dedupeId !== null && \Illuminate\Support\Facades\Schema::hasTable('processed_webhook_events')) {
                $inserted = \Illuminate\Support\Facades\DB::table('processed_webhook_events')->insertOrIgnore([
                    'id' => (string) \Illuminate\Support\Str::uuid(),
                    'webhook_id' => $dedupeId, 'event' => $eventType, 'gateway_reference' => $gateway,
                    'status' => 'processed', 'processed_at' => now(),
                    'created_at' => now(), 'updated_at' => now(),
                ]);
                if ($inserted === 0) { return; }
            } elseif ($dedupeId !== null && $payment->webhook_event_id === $dedupeId) {
                return;
            }
            $record = function (array $attrs) use ($payment, $payload, $dedupeId) {
                $payment->forceFill(array_merge([
                    'gateway_response' => GatewayResponseRedactor::redact($payload),
                    'webhook_event_id' => $dedupeId ?? $payment->webhook_event_id,
                ], $attrs))->save();
            };

            // --- Non-terminal refund states -------------------------
            if ($eventType === 'refund.pending') {
                // Money is on its way back: block fulfilment/heal
                // (refund_pending guard) but do not void tickets yet.
                if (in_array($payment->status?->value ?? (string) $payment->status, ['success', 'partially_refunded'], true)) {
                    $record(['status' => 'refund_pending']);
                } else {
                    $record([]);
                }
                Log::info("RefundWebhook: refund pending for order {$order->id}");

                return;
            }

            if ($eventType === 'refund.failed') {
                $status = $payment->status?->value ?? (string) $payment->status;
                // Only clear a pending marker we do not own: an
                // in-flight intent (rfnd-/late-) is retried by its
                // protocol, which must keep the fulfilment guard.
                $ownedIntent = $payment->refund_reference
                    && (str_starts_with((string) $payment->refund_reference, 'rfnd-')
                        || str_starts_with((string) $payment->refund_reference, 'late-'));
                if ($status === 'refund_pending' && ! $ownedIntent) {
                    $record(['status' => ((float) ($payment->refunded_amount ?? 0)) > 0
                        ? 'partially_refunded' : 'success']);
                } else {
                    $record([]);
                }
                $this->alerts->alert('refund_failed', 'Gateway reports refund failed', [
                    'gateway' => $gateway, 'order_id' => $order->id, 'event_type' => $eventType,
                ]);

                return;
            }

            if ($eventType === 'charge.dispute.remind') {
                // Reminder only: dispute still open. Never terminal —
                // treating it as a chargeback voided tickets and
                // created a settlement deduction that a later
                // declined resolution could not reverse.
                $record([]);
                $this->alerts->alert('dispute_reminder', 'Dispute reminder received; dispute still open', [
                    'gateway' => $gateway, 'order_id' => $order->id, 'event_type' => $eventType,
                ]);

                return;
            }

            if ($eventType === 'charge.dispute.resolve') {
                $resolution = strtolower((string) (data_get($payload, 'data.resolution') ?? ''));
                $accepted = in_array($resolution, ['accepted', 'merchant-accepted', 'merchant_accepted'], true);
                if (! $accepted) {
                    // Declined/unknown: funds may return to us, but
                    // voided tickets are never silently restored —
                    // a human reviews. Record + alert only.
                    $record([]);
                    $this->alerts->alert('dispute_resolved_not_accepted', 'Dispute resolved without merchant acceptance; manual review', [
                        'gateway' => $gateway, 'order_id' => $order->id,
                        'resolution' => $resolution ?: null,
                        'order_status' => $order->status,
                    ]);

                    return;
                }
                // Accepted resolution = chargeback stands; fall
                // through to the chargeback application below.
            }

            // --- Terminal money movement ----------------------------
            if (in_array($order->status, ['refunded', 'chargeback'], true)
                && in_array($payment->status?->value ?? (string) $payment->status, ['refunded', 'charged_back'], true)) {
                $record([]);

                return;
            }

            $amount = self::amountMajor($payload, $gateway, $eventType);
            if ($amount === null || $amount <= 0) {
                // Fail closed: never guess a full refund from a
                // missing amount.
                Log::error("RefundWebhook: {$eventType} for order {$order->id} missing/invalid amount; ignoring");
                $this->alerts->alert('refund_event_missing_amount', 'Refund/dispute event without a valid amount ignored (fail closed)', [
                    'gateway' => $gateway, 'order_id' => $order->id, 'event_type' => $eventType,
                ]);

                return;
            }

            $paidAmount = (float) $payment->amount;
            if ((int) round($amount * 100) > (int) round($paidAmount * 100)) {
                $this->alerts->alert('refund_amount_exceeds_payment', 'Refund event amount exceeds original payment', [
                    'gateway' => $gateway, 'order_id' => $order->id,
                    'event_type' => $eventType, 'paid_amount' => $paidAmount,
                    'refund_amount' => $amount,
                ]);
                $amount = $paidAmount; // clamp to what was actually paid
            }

            // Our own refund, already finalized by
            // PaymentGatewayService (refunded_amount incremented
            // there): the webhook is confirmation, not a second
            // refund — never double-count it.
            $refundRef = self::refundReference($payload, $gateway);
            // Precise own-refund check: our deterministic reference
            // names the refund request; if it is already finalized
            // (gateway refund id recorded), this webhook is only the
            // confirmation of money finalize already counted.
            $ownFinalized = false;
            if (! str_contains($eventType, 'dispute')
                && $refundRef !== null && str_starts_with($refundRef, 'rfnd-')
                && \Illuminate\Support\Str::isUuid(substr($refundRef, 5))) {
                $ownFinalized = \App\Features\Refunds\Models\RefundRequest::whereKey(substr($refundRef, 5))
                    ->whereNotNull('payment_gateway_refund_id')
                    ->exists();
            }
            if ($ownFinalized
                || (! str_contains($eventType, 'dispute')
                && $refundRef !== null && $payment->refund_reference === $refundRef
                && (int) round(((float) ($payment->refunded_amount ?? 0)) * 100) >= (int) round($amount * 100)
                // 'success' included for legacy partial refunds
                // finalized before they transitioned the payment to
                // partially_refunded; refunded_amount >= amount with
                // our own reference on the payment means finalize
                // already counted this money.
                && in_array($payment->status?->value ?? (string) $payment->status, ['refunded', 'partially_refunded', 'success'], true))) {
                $record([]);
                Log::info("RefundWebhook: {$eventType} for order {$order->id} already recorded via intent {$refundRef}");

                return;
            }

            $isDispute = str_contains($eventType, 'dispute');
            $gatewayTxId = self::gatewayTransactionId($payload, $gateway);

            if ($isDispute) {
                $order->update([
                    'status' => 'chargeback',
                    'failure_reason' => "Chargeback received: {$eventType}",
                ]);
                $record([
                    'status' => 'charged_back',
                    // Total money out, not just this dispute:
                    // overwriting with the dispute amount erased
                    // prior partial refunds and made settlement's
                    // remainder math deduct zero on a full
                    // chargeback. Cap at what was paid (a dispute
                    // reporting the full transaction amount after a
                    // partial refund must not double-count it).
                    'refunded_amount' => min(
                        $paidAmount,
                        round((float) ($payment->refunded_amount ?? 0) + $amount, 2)
                    ),
                    'is_fully_refunded' => (int) round(min(
                        $paidAmount,
                        round((float) ($payment->refunded_amount ?? 0) + $amount, 2)
                    ) * 100) >= (int) round($paidAmount * 100),
                    'gateway_transaction_id' => $gatewayTxId ?? $payment->gateway_transaction_id,
                    'last_error' => "Chargeback: {$eventType}",
                ]);
                $this->voidTickets($order, 'charged_back');
                $this->alerts->alert('chargeback_received', 'Chargeback/dispute event received, tickets voided', [
                    'gateway' => $gateway, 'order_id' => $order->id, 'event_type' => $eventType,
                ]);
                Log::warning("RefundWebhook: order {$order->id} chargeback received, tickets voided");

                return;
            }

            // Cumulative partial refunds never exceed the paid amount.
            $newTotal = min((float) ($payment->refunded_amount ?? 0) + $amount, $paidAmount);
            $fully = (int) round($newTotal * 100) >= (int) round($paidAmount * 100);

            $order->update([
                'status' => $fully ? 'refunded' : 'partially_refunded',
                'failure_reason' => ($fully ? 'Full' : 'Partial') . " refund processed: {$eventType}",
            ]);
            $record([
                'status' => $fully ? 'refunded' : 'partially_refunded',
                'refunded_amount' => $newTotal,
                'is_fully_refunded' => $fully,
                'refunded_at' => now(),
                'refund_reason' => data_get($payload, 'data.merchant_note')
                    ?? data_get($payload, 'data.customer_note')
                    ?? data_get($payload, 'data.comment')
                    ?? $eventType,
                'gateway_transaction_id' => $gatewayTxId ?? $payment->gateway_transaction_id,
            ]);
            if ($fully) {
                $this->voidTickets($order, 'fully_refunded');
            }
            Log::info("RefundWebhook: order {$order->id} " . ($fully ? 'fully' : 'partially') . " refunded ({$amount})");
        });
    }

    private function voidTickets(Order $order, string $refundStatus): void
    {
        if ($order->tickets()->where('status', 'valid')->count() > 0) {
            $order->tickets()->where('status', 'valid')->update([
                'status' => 'void',
                'refund_status' => $refundStatus,
            ]);
            Cache::forget('dashboard-overview:' . $order->user_id);
        }
    }
}

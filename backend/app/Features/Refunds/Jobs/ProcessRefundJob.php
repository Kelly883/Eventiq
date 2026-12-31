<?php

namespace App\Features\Refunds\Jobs;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\Refunds\Enums\RefundStatusEnum;
use App\Features\Refunds\Models\RefundRequest;
use App\Services\PaymentGatewayService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Processes an approved (or previously failed) refund through the
 * payment gateway.
 *
 * Claim is atomic: a single conditional UPDATE moves approved|failed
 * (or a STALE processing claim left by a crashed worker) ->
 * processing and increments processing_attempts; only the worker
 * that wins the update calls the gateway, so concurrent jobs cannot
 * double-refund. The gateway refund itself is exactly-once per
 * intent: intent persisted before the call, deterministic reference,
 * reconcile-before-reissue on retry (see
 * PaymentGatewayService::processRefund). Queue retries re-enter
 * from 'failed' until config('refunds.max_processing_attempts').
 */
class ProcessRefundJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public $tries = 5;
    public $backoff = [60, 120, 300, 600];
    public $timeout = 120;

    /** A processing claim older than this is a crashed worker's. */
    private const STALE_PROCESSING_SECONDS = 180;

    public function __construct(
        public string $refundRequestId
    ) {}

    public function handle(): void
    {
        $maxAttempts = (int) config('refunds.max_processing_attempts', 3);

        $claimed = RefundRequest::where('id', $this->refundRequestId)
            ->where(function ($q) {
                $q->whereIn('status', [RefundStatusEnum::APPROVED->value, RefundStatusEnum::FAILED->value])
                    // Crash window: a worker that died after claiming
                    // (possibly after the gateway accepted the refund)
                    // leaves status=processing forever. Reclaim stale
                    // claims; processRefund reconciles the persisted
                    // intent against the gateway before re-issuing.
                    ->orWhere(function ($stale) {
                        $stale->where('status', RefundStatusEnum::PROCESSING->value)
                            ->where(function ($when) {
                                $when->whereNull('processing_started_at')
                                    ->orWhere('processing_started_at', '<', now()->subSeconds(self::STALE_PROCESSING_SECONDS));
                            });
                    });
            })
            ->where('processing_attempts', '<', $maxAttempts)
            ->update([
                'status' => RefundStatusEnum::PROCESSING->value,
                'processing_started_at' => now(),
                'processing_attempts' => DB::raw('processing_attempts + 1'),
                'updated_at' => now(),
            ]);

        if ($claimed === 0) {
            $current = RefundRequest::find($this->refundRequestId);
            if ($current
                && $current->status === RefundStatusEnum::PROCESSING
                && $current->processing_attempts < $maxAttempts) {
                // Another worker holds a fresh claim, or a crashed
                // worker's claim has not gone stale yet. Retry later
                // instead of dropping the refund on the floor; the
                // retry either sees it completed or reclaims it stale.
                throw new \RuntimeException("Refund {$this->refundRequestId} is already processing; retrying.");
            }
            Log::info("ProcessRefundJob: refund {$this->refundRequestId} not claimable (not approved/failed, already completed, or attempt cap reached)");
            return;
        }

        $refundRequest = RefundRequest::findOrFail($this->refundRequestId);

        // Recheck checked-in at execution time: a ticket can be
        // admitted after the refund was requested/approved (door
        // scan racing approval), and refunding it then pays the
        // attendee for an event they attended. Event-cancellation
        // refunds are exempt — a checked-in attendee is still owed
        // their money when the event is cancelled. A refund the
        // gateway already accepted (recorded id or persisted intent)
        // is also exempt: the money may already have moved, so it
        // must reconcile/complete rather than be rejected here.
        $reason = $refundRequest->reason instanceof \BackedEnum
            ? $refundRequest->reason->value : (string) ($refundRequest->reason ?? '');
        $intentPersisted = is_array($refundRequest->payment_gateway_response)
            && isset($refundRequest->payment_gateway_response['refund_intent']);
        $eventCancelled = $refundRequest->event()->value('status') === 'cancelled';
        if ($reason !== \App\Features\Refunds\Enums\RefundReasonEnum::EVENT_CANCELLED->value
            && ! $eventCancelled
            && ! $refundRequest->payment_gateway_refund_id
            && ! $intentPersisted) {
            $ticket = $refundRequest->ticket()->first();
            if ($ticket && ($ticket->status === 'checked_in' || $ticket->checked_in || $ticket->checked_in_at !== null)) {
                RefundRequest::where('id', $this->refundRequestId)
                    ->where('status', RefundStatusEnum::PROCESSING->value)
                    ->update([
                        'status' => RefundStatusEnum::REJECTED->value,
                        'rejection_reason' => 'Ticket was checked in before the refund was processed.',
                        'admin_notes' => 'Auto-rejected at processing: ticket checked in.',
                        'reviewed_at' => now(),
                        'updated_at' => now(),
                    ]);
                $this->logAudit('refund.rejected', 'Refund rejected at processing: ticket already checked in');

                return;
            }
        }

        try {
            $result = app(PaymentGatewayService::class)->processRefund($refundRequest->id);

            // Void ticket/order BEFORE marking completed: a crash in
            // between is reclaimed stale and re-runs idempotently,
            // instead of leaving a completed refund with a valid ticket.
            $this->markTicketRefunded($refundRequest);

            // Re-read: processRefund finalized payment_gateway_refund_id
            // / response (incl. the refund intent) on the row; the
            // copy fetched before the call is stale.
            $finalized = RefundRequest::find($this->refundRequestId);
            RefundRequest::where('id', $this->refundRequestId)
                ->where('status', RefundStatusEnum::PROCESSING->value)
                ->update([
                    'status' => RefundStatusEnum::COMPLETED->value,
                    'completed_at' => now(),
                    'payment_gateway_refund_id' => $finalized?->payment_gateway_refund_id
                        ?? $result['id'] ?? $result['flw_ref'] ?? $result['refund_id'] ?? null,
                    'payment_gateway_response' => json_encode(
                        \App\Features\Payment\Support\GatewayResponseRedactor::redact(
                            is_array($finalized?->payment_gateway_response) && $finalized->payment_gateway_response !== []
                                ? $finalized->payment_gateway_response
                                : $result
                        )
                    ),
                    'updated_at' => now(),
                ]);

            $this->logAudit('refund.completed', 'Refund successfully processed through payment gateway');

            $this->queueCancellationTopUp($refundRequest->fresh() ?? $refundRequest);
        } catch (\Throwable $e) {
            Log::error("ProcessRefundJob failed for refund request {$this->refundRequestId}: " . $e->getMessage(), [
                'exception' => $e,
            ]);

            // Preserve the persisted refund intent: overwriting
            // payment_gateway_response here would erase the marker
            // the retry reconciles against the gateway.
            $current = RefundRequest::find($this->refundRequestId);
            $response = is_array($current?->payment_gateway_response)
                ? $current->payment_gateway_response : [];
            $response['error'] = $e->getMessage();
            $response['failed_at'] = now()->toDateTimeString();
            RefundRequest::where('id', $this->refundRequestId)
                ->where('status', RefundStatusEnum::PROCESSING->value)
                ->update([
                    'status' => RefundStatusEnum::FAILED->value,
                    'payment_gateway_response' => json_encode(\App\Features\Payment\Support\GatewayResponseRedactor::redact($response)),
                    'updated_at' => now(),
                ]);

            $this->logAudit('refund.failed', 'Refund processing failed: ' . $e->getMessage());

            // Re-throw for queue retry while attempts remain; the retry
            // re-claims from 'failed'. Once the cap is hit, stop retrying.
            if ($refundRequest->fresh()->processing_attempts < $maxAttempts) {
                throw $e;
            }
        }
    }

    /**
     * Event cancellation while this refund was already approved /
     * processing / failed could not create a second active refund
     * for the ticket (one-active unique index), so it recorded the
     * remaining top-up due in admin_notes
     * (event_cancelled_topup_due=<amount>, see
     * EventCancellationService). Now that this refund has completed,
     * queue that remainder as its own pre-approved cancellation
     * refund. The cumulative cap in processRefund still guards the
     * total against the amount actually paid.
     */
    private function queueCancellationTopUp(RefundRequest $completed): void
    {
        if (! preg_match('/event_cancelled_topup_due=([0-9]+(?:\.[0-9]{1,2})?)/', (string) $completed->admin_notes, $m)) {
            return;
        }
        $amount = round((float) $m[1], 2);
        if ($amount <= 0) {
            return;
        }

        try {
            // Autocommit conditional claim, no DB::transaction +
            // lockForUpdate (25P02 on the Neon pooler). The claim
            // UPDATE consumes the marker only from the exact
            // admin_notes observed, so a racing completion that
            // already consumed it affects 0 rows and queues
            // nothing. The top-up's unique idempotency key is the
            // second arbiter. A failure after the claim restores
            // the marker (conditional on our queued marker) so a
            // later completion can retry instead of the top-up
            // being silently dropped.
            $observedNotes = (string) $completed->admin_notes;
            $queuedNotes = trim(preg_replace(
                '/event_cancelled_topup_due=[0-9]+(?:\.[0-9]{1,2})?/',
                'event_cancelled_topup_queued=' . number_format($amount, 2, '.', ''),
                $observedNotes
            ));
            $claimed = RefundRequest::whereKey($completed->id)
                ->where('admin_notes', $observedNotes)
                ->update(['admin_notes' => $queuedNotes, 'updated_at' => now()]);
            if ($claimed !== 1) {
                return; // already consumed by a racing completion
            }

            $restoreMarker = function () use ($completed, $observedNotes, $queuedNotes) {
                \App\Support\AbortedConnectionGuard::clear('refund.topup_restore', (string) $completed->id);
                RefundRequest::whereKey($completed->id)
                    ->where('admin_notes', $queuedNotes)
                    ->update(['admin_notes' => $observedNotes, 'updated_at' => now()]);
            };

            if (RefundRequest::where('ticket_id', $completed->ticket_id)
                ->whereIn('status', RefundStatusEnum::activeValues())->exists()) {
                // Another active refund owns the ticket; keep the
                // marker due instead of consuming it into nothing.
                $restoreMarker();
                Log::warning('ProcessRefundJob: cancellation top-up deferred, active refund exists', [
                    'refund_request_id' => $completed->id,
                ]);

                return;
            }

            try {
                $topUp = RefundRequest::create([
                    'ticket_id' => $completed->ticket_id,
                    'order_id' => $completed->order_id,
                    'user_id' => $completed->user_id,
                    'guest_email' => $completed->guest_email,
                    'event_id' => $completed->event_id,
                    'payment_id' => $completed->payment_id,
                    'original_amount' => $completed->original_amount,
                    'refund_amount' => $amount,
                    'approved_amount' => $amount,
                    'refund_percentage' => (float) $completed->original_amount > 0
                        ? round($amount / (float) $completed->original_amount * 100, 2) : 100,
                    'requested_amount' => $amount,
                    'currency' => $completed->currency,
                    'reason' => \App\Features\Refunds\Enums\RefundReasonEnum::EVENT_CANCELLED->value,
                    'explanation' => 'Event cancellation top-up after partial refund.',
                    'refund_method' => \App\Features\Refunds\Enums\RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value,
                    'status' => RefundStatusEnum::APPROVED->value,
                    'approved_at' => now(),
                    'reviewed_at' => now(),
                    'reference_number' => 'REF-' . strtoupper(\Illuminate\Support\Str::random(10)),
                    'expected_processing_days' => 3,
                    'idempotency_key' => 'event-cancel-topup:' . $completed->id,
                ]);
            } catch (\Illuminate\Database\UniqueConstraintViolationException $e) {
                // The top-up row already exists (a racing run
                // created it): marker stays consumed, dispatch the
                // existing row below via $topUp lookup.
                $topUp = RefundRequest::where('idempotency_key', 'event-cancel-topup:' . $completed->id)->first();
                if (! $topUp) {
                    $restoreMarker();
                    throw $e;
                }
            } catch (\Throwable $e) {
                $restoreMarker();
                throw $e;
            }

            if ($topUp) {
                self::dispatch($topUp->id);
            }
        } catch (\Throwable $e) {
            // The completed refund stands; a failed top-up queue is
            // logged for manual follow-up, never a reason to fail
            // (and retry) the refund that already paid out.
            Log::error('ProcessRefundJob: cancellation top-up queue failed: ' . $e->getMessage(), [
                'refund_request_id' => $completed->id,
            ]);
        }
    }

    private function markTicketRefunded(RefundRequest $refundRequest): void
    {
        try {
            $ticket = $refundRequest->ticket;
            if ($ticket && $ticket->status === 'valid') {
                $attrs = ['status' => 'void'];
                if (\Illuminate\Support\Facades\Schema::hasColumn('tickets', 'refund_status')) {
                    $attrs['refund_status'] = 'refunded';
                }
                $ticket->forceFill($attrs)->save();
            }
            // Order is only marked refunded when every ticket on it is
            // void/refunded; partial refunds leave the order completed.
            $order = $refundRequest->order;
            if ($order && $order->status === 'completed'
                && !$order->tickets()->where('status', 'valid')->exists()) {
                $order->forceFill(['status' => 'refunded'])->save();
            }
        } catch (\Throwable $e) {
            Log::error('ProcessRefundJob: ticket/order status update failed: ' . $e->getMessage());
            throw $e; // never mark refund completed with a still-valid ticket
        }
    }

    private function logAudit(string $action, string $message): void
    {
        try {
            app(AuditLogService::class)->log($action, 'refund_request', $this->refundRequestId, [
                'message' => $message,
                'processed_at' => now()->toDateTimeString(),
            ], null, null, $action === 'refund.failed' ? 'failure' : 'success');
        } catch (\Throwable $e) {
            Log::warning('ProcessRefundJob: audit log failed: ' . $e->getMessage());
        }
    }
}

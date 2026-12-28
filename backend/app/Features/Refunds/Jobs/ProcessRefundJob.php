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

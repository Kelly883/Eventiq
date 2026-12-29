<?php

namespace App\Features\Payouts\Services;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\Payment\Enums\PaymentStatus;
use App\Features\Payment\Jobs\ProcessOrganizerPayoutJob;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payment\Services\PayoutService;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Support\Money;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use RuntimeException;

/**
 * Wires an approved settlement Payout to transfer execution.
 *
 * Safety properties:
 * - ALL pre-checks (amount vs calculated net, payout method exists,
 *   bank cooling-off/verification, fraud hold/events, gateway
 *   connection) run BEFORE the claim: a blocked payout stays
 *   approved/failed-retryable and never burns a retry.
 * - Fraud override is an explicit, audited superadmin path
 *   (fraud_override_reason required by the controller).
 * - Atomic conditional claim approved|failed -> processing.
 * - Deterministic persisted gateway reference; reconcile-before-retry
 *   in PayoutService means a lost gateway response cannot double-pay.
 * - Audit rows carry bank last4 only, never the full account number.
 */
class PayoutTransferService
{
    public function __construct(private PayoutService $payoutService)
    {
    }

    public function process(
        Payout $payout,
        ?string $actorId = null,
        ?string $gateway = null,
        bool $fraudOverride = false,
        ?string $fraudOverrideReason = null,
    ): Payout {
        $payout->refresh();

        if ($payout->status === PayoutStatus::Failed && ! $payout->canRetry()) {
            throw new RuntimeException('Payout is failed and not retryable yet (retry limit or backoff).');
        }
        if (! in_array($payout->status, [PayoutStatus::Approved, PayoutStatus::Failed], true)) {
            throw new RuntimeException(
                "Only approved (or retryable failed) payouts can be processed; payout is {$payout->status->value}."
            );
        }

        $organizer = $payout->organizer;
        if (! $organizer) {
            throw new RuntimeException('Payout has no organizer.');
        }

        $amount = Money::normalize((string) $payout->payout_amount);
        if (! Money::isPositive($amount)) {
            throw new RuntimeException('Payout amount must be positive.');
        }
        $calculation = $payout->calculation;
        if ($calculation) {
            $calculatedNet = ($calculation->calculation_details ?? [])['payout_amount'] ?? null;
            if ($calculatedNet !== null && Money::compare($amount, (string) $calculatedNet) > 0) {
                throw new RuntimeException('Payout amount exceeds the calculated net amount.');
            }
        }
        if (Money::compare($amount, (string) $payout->net_revenue) > 0 && Money::isPositive((string) $payout->net_revenue)) {
            throw new RuntimeException('Payout amount exceeds net revenue.');
        }

        $method = $payout->payoutMethod
            ?? OrganizerPayoutMethod::where('organizer_id', $organizer->id)
                ->orderByDesc('is_default')->first();
        if ($method && (int) $method->organizer_id !== (int) $organizer->id) {
            throw new RuntimeException('Payout method does not belong to this organizer.');
        }
        if (! $method) {
            throw new RuntimeException('Organizer has no payout method on file.');
        }
        // Destination is pinned once a transfer attempt has claimed
        // a payout method: a retry after a bank change must not
        // silently redirect the settlement to the new account
        // (PayoutService enforces the same pin by fingerprint).
        if ($payout->payout_method_id
            && (int) $payout->payout_method_id !== (int) $method->id) {
            throw new RuntimeException(
                'Payout destination is pinned to the payout method used on the first attempt; '
                .'refusing to switch bank accounts on retry.'
            );
        }
        if ($method->isCoolingOff()) {
            throw new RuntimeException(
                'Payout bank account is in cooling-off until '
                .$method->payout_available_at->toDateTimeString()
                .' (recent bank change). Payout remains approved.'
            );
        }
        if (config('payouts.require_verified_bank_account', false) && ! $method->isVerified()) {
            throw new RuntimeException(
                'Payout bank account is not verified. Verify it before processing.'
            );
        }

        $gateway = $gateway
            ?? (in_array($payout->payout_method, ['paystack', 'flutterwave'], true)
                ? $payout->payout_method
                : config('payouts.default_gateway', 'paystack'));

        $allowed = ($payout->policy_snapshot ?? [])['allowed_payout_methods'] ?? null;
        if (is_array($allowed) && $allowed !== [] && ! in_array($gateway, $allowed, true)
            && ! in_array('bank_transfer', $allowed, true)) {
            throw new RuntimeException("Gateway {$gateway} is not allowed by the settlement policy.");
        }

        // Fraud/connection gate BEFORE claim: blocked = no state change,
        // no retry burned. Override is recorded on the payout + audit.
        try {
            $this->payoutService->assertTransferAllowed($organizer, $gateway, $fraudOverride, (int) round(((float) $payout->payout_amount) * 100));
        } catch (RuntimeException $e) {
            $this->audit('payout.blocked', $payout, $actorId, [
                'reason' => $e->getMessage(),
                'bank_account_last4' => $method->last4(),
                'gateway' => $gateway,
            ]);
            throw $e;
        }

        $reference = $payout->gatewayReference();

        // Atomic claim.
        $claimed = DB::table('payouts')
            ->where('id', $payout->id)
            ->whereIn('status', [PayoutStatus::Approved->value, PayoutStatus::Failed->value])
            ->whereNull('deleted_at')
            ->update([
                'status' => PayoutStatus::Processing->value,
                'processing_started_at' => now(),
                'payout_method_id' => $method->id,
                'gateway_reference' => $reference,
                'fraud_override_by' => $fraudOverride ? $actorId : $payout->fraud_override_by,
                'fraud_override_at' => $fraudOverride ? now() : $payout->fraud_override_at,
                'fraud_override_reason' => $fraudOverride ? $fraudOverrideReason : $payout->fraud_override_reason,
                'updated_at' => now(),
            ]);
        if ($claimed !== 1) {
            throw new RuntimeException('Payout was already claimed for processing.');
        }
        $payout->refresh();

        $this->audit('payout.processing', $payout, $actorId, [
            'amount' => $amount,
            'currency' => $payout->currency,
            'gateway' => $gateway,
            'gateway_reference' => $reference,
            'bank_account_last4' => $method->last4(),
            'bank_name' => $method->bank_name,
            'fraud_override' => $fraudOverride ?: null,
            'fraud_override_reason' => $fraudOverride ? $fraudOverrideReason : null,
        ]);

        try {
            $transfer = $this->payoutService->initiateOrganizerPayout(
                organizer: $organizer,
                amount: (float) $amount,
                gateway: $gateway,
                bankDetails: $method->toBankDetailsArray(),
                narration: 'Settlement payout '.$payout->settlement_period_start_date?->toDateString()
                    .' to '.$payout->settlement_period_end_date?->toDateString(),
                idempotencyKey: 'settlement:'.$payout->id,
                settlementId: $payout->id,
                initiatedBy: $actorId,
                gatewayReference: $reference,
                fraudOverride: $fraudOverride,
            );
        } catch (\Throwable $e) {
            $payout->refresh();
            if ($payout->status === PayoutStatus::Processing) {
                $payout->markAsFailed($e->getMessage());
            }
            $this->audit('payout.failed', $payout, $actorId, [
                'reason' => $e->getMessage(),
                'gateway_reference' => $reference,
                'bank_account_last4' => $method->last4(),
            ]);
            throw $e;
        }

        $payout->refresh();
        if ($transfer->status === PaymentStatus::SUCCESS) {
            $payout->markAsCompleted($transfer->gateway_transfer_id, [
                'organizer_payout_id' => $transfer->id,
                'reference' => $transfer->reference,
            ]);
            $this->audit('payout.completed', $payout, $actorId, [
                'amount' => $amount, 'currency' => $payout->currency,
                'gateway' => $gateway, 'gateway_reference' => $reference,
                'bank_account_last4' => $method->last4(),
            ]);
        } elseif ($transfer->status === PaymentStatus::FAILED) {
            $payout->markAsFailed($transfer->failure_reason ?? 'Gateway transfer failed');
            $this->audit('payout.failed', $payout, $actorId, [
                'reason' => $transfer->failure_reason,
                'gateway_reference' => $reference,
                'bank_account_last4' => $method->last4(),
            ]);
        } else {
            $payout->forceFill([
                'payment_gateway_payout_id' => $transfer->gateway_transfer_id,
                'payment_gateway_response' => [
                    'organizer_payout_id' => $transfer->id,
                    'reference' => $transfer->reference,
                    'gateway_status' => $transfer->status->value,
                ],
            ])->save();
        }

        return $payout->fresh();
    }

    /** Reconcile a processing payout against the gateway. */
    public function reconcile(Payout $payout): Payout
    {
        $transfer = $payout->transfer;
        if (! $transfer || $payout->status !== PayoutStatus::Processing) {
            return $payout;
        }
        $transfer = $this->payoutService->refreshTransferStatus($transfer);
        if ($transfer->status === PaymentStatus::SUCCESS) {
            $payout->markAsCompleted($transfer->gateway_transfer_id, [
                'organizer_payout_id' => $transfer->id,
                'reference' => $transfer->reference,
            ]);
            $this->audit('payout.completed', $payout, null, [
                'gateway_reference' => $transfer->reference, 'reconciled' => true,
            ]);
        } elseif ($transfer->status === PaymentStatus::FAILED) {
            $payout->markAsFailed($transfer->failure_reason ?? 'Gateway transfer failed');
            $this->audit('payout.failed', $payout, null, [
                'reason' => $transfer->failure_reason, 'reconciled' => true,
            ]);
        }

        return $payout->fresh();
    }

    /**
     * Sweep stale processing payouts: reconcile each against the
     * gateway; ones still processing past the stale window are
     * re-dispatched for polling. Returns counts.
     *
     * @return array{checked:int, completed:int, failed:int, redispatched:int}
     */
    public function sweepStaleProcessing(?int $minutes = null): array
    {
        $minutes = $minutes ?? (int) config('payouts.stale_processing_minutes', 60);
        $counts = ['checked' => 0, 'completed' => 0, 'failed' => 0, 'redispatched' => 0];
        Payout::query()->staleProcessing($minutes)->orderBy('processing_started_at')
            ->chunkById(100, function ($payouts) use (&$counts) {
                foreach ($payouts as $payout) {
                    $counts['checked']++;
                    try {
                        $result = $this->reconcile($payout);
                    } catch (\Throwable $e) {
                        Log::warning('Stale payout reconcile failed', [
                            'payout_id' => $payout->id, 'error' => $e->getMessage(),
                        ]);
                        $result = $payout->fresh();
                    }
                    if ($result->status === PayoutStatus::Completed) {
                        $counts['completed']++;
                    } elseif ($result->status === PayoutStatus::Failed) {
                        $counts['failed']++;
                    } else {
                        ProcessOrganizerPayoutJob::dispatch($result->id);
                        $counts['redispatched']++;
                    }
                }
            });

        return $counts;
    }

    /**
     * Auto-dispatch approved payouts (and due retries) for transfer.
     * Only when config payouts.auto_dispatch is enabled; the job's
     * conditional claim makes duplicate dispatch harmless.
     */
    public function dispatchApproved(int $limit = 100): int
    {
        if (! config('payouts.auto_dispatch', false)) {
            return 0;
        }
        $ids = Payout::query()
            ->where(function ($q) {
                $q->where('status', PayoutStatus::Approved->value)
                    ->orWhere(fn ($w) => $w->where('status', PayoutStatus::Failed->value)
                        ->where(fn ($r) => $r->whereNull('next_retry_at')
                            ->orWhere('next_retry_at', '<=', now())));
            })
            ->where('payout_amount', '>', 0)
            ->orderBy('created_at')->limit($limit)->pluck('id');
        foreach ($ids as $id) {
            ProcessOrganizerPayoutJob::dispatch($id);
        }

        return $ids->count();
    }

    private function audit(string $action, Payout $payout, ?string $actorId, array $changes): void
    {
        try {
            app(AuditLogService::class)->log($action, 'payout', $payout->id, $changes, $actorId);
        } catch (\Throwable $e) {
            Log::warning('Payout audit failed', ['action' => $action, 'error' => $e->getMessage()]);
        }
    }
}

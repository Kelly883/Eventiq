<?php

namespace App\Features\Payouts\Services;

use App\Features\Payment\Enums\PaymentStatus;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payment\Services\PayoutService;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Support\Money;
use Illuminate\Support\Facades\DB;
use RuntimeException;

/**
 * Wires an approved settlement Payout to transfer execution
 * (OrganizerPayout via PayoutService).
 *
 * Safety properties:
 * - Pre-checks (amount vs calculated net, payout method exists)
 *   happen before any state change.
 * - The payout is claimed with one conditional UPDATE
 *   (approved|failed -> processing); a concurrent second call
 *   affects 0 rows and is rejected, so a settlement can never be
 *   transferred twice.
 * - The OrganizerPayout idempotency key is the settlement payout id.
 * - Gateway failure marks the payout failed with retry backoff;
 *   success completes it; gateway-accepted-but-pending leaves it
 *   processing for status reconciliation (no transfer webhooks).
 */
class PayoutTransferService
{
    public function __construct(private PayoutService $payoutService)
    {
    }

    /**
     * @throws RuntimeException on invalid state / missing method /
     *         amount mismatch (no state changed), or rethrown
     *         gateway failure after the payout is marked failed.
     */
    public function process(Payout $payout, ?string $actorId = null, ?string $gateway = null): Payout
    {
        $payout->refresh();

        if ($payout->status === PayoutStatus::Failed && !$payout->canRetry()) {
            throw new RuntimeException('Payout is failed and not retryable yet (retry limit or backoff).');
        }
        if (!in_array($payout->status, [PayoutStatus::Approved, PayoutStatus::Failed], true)) {
            throw new RuntimeException(
                "Only approved (or retryable failed) payouts can be processed; payout is {$payout->status->value}."
            );
        }

        $organizer = $payout->organizer;
        if (!$organizer) {
            throw new RuntimeException('Payout has no organizer.');
        }

        // Balance check: never transfer more than the calculated net.
        $amount = Money::normalize((string) $payout->payout_amount);
        if (!Money::isPositive($amount)) {
            throw new RuntimeException('Payout amount must be positive.');
        }
        $calculation = $payout->calculation;
        if ($calculation) {
            $details = $calculation->calculation_details ?? [];
            $calculatedNet = $details['payout_amount'] ?? null;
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
        if (!$method) {
            throw new RuntimeException('Organizer has no payout method on file.');
        }

        $gateway = $gateway
            ?? (in_array($payout->payout_method, ['paystack', 'flutterwave'], true)
                ? $payout->payout_method
                : config('payouts.default_gateway', 'paystack'));

        $allowed = ($payout->policy_snapshot ?? [])['allowed_payout_methods'] ?? null;
        if (is_array($allowed) && $allowed !== [] && !in_array($gateway, $allowed, true)
            && !in_array('bank_transfer', $allowed, true)) {
            throw new RuntimeException("Gateway {$gateway} is not allowed by the settlement policy.");
        }

        // Atomic claim.
        $claimed = DB::table('payouts')
            ->where('id', $payout->id)
            ->whereIn('status', [PayoutStatus::Approved->value, PayoutStatus::Failed->value])
            ->whereNull('deleted_at')
            ->update([
                'status' => PayoutStatus::Processing->value,
                'processing_started_at' => now(),
                'payout_method_id' => $method->id,
                'updated_at' => now(),
            ]);
        if ($claimed !== 1) {
            throw new RuntimeException('Payout was already claimed for processing.');
        }
        $payout->refresh();

        try {
            $transfer = $this->payoutService->initiateOrganizerPayout(
                organizer: $organizer,
                amount: (float) $amount,
                gateway: $gateway,
                bankDetails: $method->toBankDetailsArray(),
                narration: 'Settlement payout ' . $payout->settlement_period_start_date?->toDateString()
                    . ' to ' . $payout->settlement_period_end_date?->toDateString(),
                idempotencyKey: 'settlement:' . $payout->id,
                settlementId: $payout->id,
                initiatedBy: $actorId,
            );
        } catch (\Throwable $e) {
            $payout->refresh();
            if ($payout->status === PayoutStatus::Processing) {
                $payout->markAsFailed($e->getMessage());
            }
            throw $e;
        }

        $payout->refresh();
        if ($transfer->status === PaymentStatus::SUCCESS) {
            $payout->markAsCompleted($transfer->gateway_transfer_id, [
                'organizer_payout_id' => $transfer->id,
                'reference' => $transfer->reference,
            ]);
        } elseif ($transfer->status === PaymentStatus::FAILED) {
            $payout->markAsFailed($transfer->failure_reason ?? 'Gateway transfer failed');
        } else {
            // Accepted by gateway, awaiting final status: store the
            // gateway id and stay in processing for reconciliation.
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

    /**
     * Reconcile a processing payout against the gateway transfer
     * status (no transfer webhooks exist). Returns updated payout.
     */
    public function reconcile(Payout $payout): Payout
    {
        $transfer = $payout->transfer;
        if (!$transfer || $payout->status !== PayoutStatus::Processing) {
            return $payout;
        }
        $transfer = $this->payoutService->refreshTransferStatus($transfer);
        if ($transfer->status === PaymentStatus::SUCCESS) {
            $payout->markAsCompleted($transfer->gateway_transfer_id, [
                'organizer_payout_id' => $transfer->id,
                'reference' => $transfer->reference,
            ]);
        } elseif ($transfer->status === PaymentStatus::FAILED) {
            $payout->markAsFailed($transfer->failure_reason ?? 'Gateway transfer failed');
        }
        return $payout->fresh();
    }
}

<?php

namespace App\Features\Payment\Services;

use App\Features\Fraud\Models\FraudEvent;
use App\Features\Payment\Enums\PaymentStatus;
use App\Features\Payment\Models\OrganizerPayout;
use App\Models\Organizer;
use App\Services\PaymentGatewayService;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Transfer execution for organizer payouts.
 *
 * Idempotency / no-double-transfer:
 * - payout_idempotency_key is unique; replay returns the existing row.
 * - The gateway reference is DETERMINISTIC (derived from the
 *   idempotency key unless the caller supplies the settlement's
 *   persisted reference), stored on the row BEFORE the gateway call,
 *   and reused verbatim on every retry — the gateway dedupes by
 *   reference, so a lost response cannot become a second transfer.
 * - Before re-attempting a failed transfer, the gateway is queried
 *   for that reference (reconcile-before-retry): success/processing
 *   settles the local row without a new transfer.
 */
class PayoutService
{
    public function __construct(
        private PaymentGatewayService $paymentGatewayService,
    ) {
    }

    public static function deterministicReference(string $idempotencyKey): string
    {
        return 'stl_'.substr(hash('sha256', $idempotencyKey), 0, 32);
    }

    /**
     * Pre-claim fraud/connection gate. Callers run this BEFORE
     * claiming the settlement so a blocked payout stays approved and
     * does not burn a retry. $fraudOverride is the audited superadmin
     * override path; gateway-connection checks still apply.
     */
    public function assertTransferAllowed(Organizer $organizer, string $gateway, bool $fraudOverride = false, ?int $amountMinor = null): void
    {
        // Central eligibility (tier + amount limit + AML). Unlike the
        // fraud checks below this is NOT bypassed by the superadmin
        // fraud override — verification is the organizer's to
        // complete, and the settlement stays approved meanwhile.
        // fraud_hold itself is handled below so the override keeps
        // its existing meaning for that one reason.
        $eligibility = app(\App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class)
            ->payoutEligibility($organizer, $amountMinor);
        $hardReasons = array_values(array_diff($eligibility['reasons'], ['organizer_fraud_hold']));
        if ($hardReasons !== []) {
            Log::warning("Payout blocked: organizer {$organizer->id} eligibility", [
                'reasons' => $hardReasons, 'tier' => $eligibility['tier'],
                'required_tier' => $eligibility['requiredTier'],
            ]);
            throw new \RuntimeException(
                'Organizer payout blocked: '.implode(', ', $hardReasons)
                ." (tier {$eligibility['tier']}"
                .($eligibility['requiredTier'] ? ", requires tier {$eligibility['requiredTier']}" : '')
                .'). Complete the next verification step to unlock this payout.'
            );
        }
        if (! $fraudOverride) {
            if ($organizer->fraud_hold) {
                Log::warning("Payout blocked: organizer {$organizer->id} is under fraud hold");
                throw new \RuntimeException(
                    "Organizer payout blocked: account under fraud investigation. Reason: {$organizer->fraud_hold_reason}"
                );
            }
            $activeFraudEvents = FraudEvent::where('user_id', $organizer->user_id)
                ->whereIn('status', FraudEvent::BLOCKING_STATUSES)
                ->where('created_at', '>=', now()->subDays(30))
                ->count();
            if ($activeFraudEvents > 0) {
                Log::warning("Payout blocked: organizer {$organizer->id} has {$activeFraudEvents} active fraud events");
                throw new \RuntimeException(
                    'Organizer payout blocked: account has active fraud events under investigation.'
                );
            }
        }
        if ($gateway === 'paystack' && ! $organizer->isPaystackConnected()) {
            throw new \RuntimeException('Organizer does not have Paystack connected.');
        }
        if ($gateway === 'flutterwave' && ! $organizer->isFlutterwaveConnected()) {
            throw new \RuntimeException('Organizer does not have Flutterwave connected.');
        }
    }

    /**
     * @throws \RuntimeException If payout is blocked or the gateway fails
     */
    public function initiateOrganizerPayout(
        Organizer $organizer,
        float $amount,
        string $gateway,
        array $bankDetails,
        string $narration,
        string $idempotencyKey,
        ?string $settlementId = null,
        ?string $initiatedBy = null,
        ?string $gatewayReference = null,
        bool $fraudOverride = false,
    ): OrganizerPayout {
        $reference = $gatewayReference ?: self::deterministicReference($idempotencyKey);
        $existing = OrganizerPayout::where('payout_idempotency_key', $idempotencyKey)->first();

        if ($existing && $existing->status === PaymentStatus::SUCCESS) {
            return $existing;
        }
        if ($existing && $existing->status === PaymentStatus::PROCESSING) {
            return $this->refreshTransferStatus($existing);
        }

        $this->assertTransferAllowed($organizer, $gateway, $fraudOverride, (int) round($amount * 100));

        if ($existing) {
            // Failed attempt: reconcile BEFORE any new transfer. The
            // previous call may have reached the gateway even though
            // we recorded a failure (lost response / crash).
            $existing->forceFill([
                'attempt_count' => ($existing->attempt_count ?? 0) + 1,
                'last_attempt_at' => now(),
                'reference' => $existing->reference ?: $reference,
                'settlement_id' => $settlementId ?? $existing->settlement_id,
            ])->save();
            $reconciled = $this->reconcileByReference($existing);
            if ($reconciled->status !== PaymentStatus::FAILED) {
                return $reconciled;
            }
            $payout = $existing;
            $payout->forceFill([
                'status' => PaymentStatus::PENDING,
                'failure_reason' => null,
                // SAME reference: gateway dedupes if it already has it.
                'reference' => $existing->reference ?: $reference,
            ])->save();
        } else {
            try {
                $payout = OrganizerPayout::create([
                    'organizer_id' => $organizer->id,
                    'gateway' => $gateway,
                    'reference' => $reference,
                    'status' => PaymentStatus::PENDING,
                    'amount' => $amount,
                    'net_amount' => $amount,
                    'currency' => $organizer->currency ?? 'NGN',
                    'payout_idempotency_key' => $idempotencyKey,
                    'settlement_id' => $settlementId,
                    'initiated_by' => $initiatedBy,
                    'attempt_count' => 1,
                    'last_attempt_at' => now(),
                    'metadata' => [
                        'narration' => $narration,
                        'initiated_at' => now()->toIso8601String(),
                        'gateway_reference' => $reference,
                        'bank_account_last4' => isset($bankDetails['account_number'])
                            ? substr(preg_replace('/\D/', '', (string) $bankDetails['account_number']), -4)
                            : null,
                        'fraud_override' => $fraudOverride ?: null,
                    ],
                ]);
            } catch (QueryException $e) {
                $winner = OrganizerPayout::where('payout_idempotency_key', $idempotencyKey)->first();
                if ($winner) {
                    return $winner->status === PaymentStatus::PROCESSING
                        ? $this->refreshTransferStatus($winner)
                        : $winner;
                }
                throw $e;
            }
        }

        try {
            $result = $this->paymentGatewayService->initiatePayout(
                $gateway, $amount, $bankDetails, $narration, $payout->reference,
            );
            $gatewayStatus = strtolower((string) ($result['status'] ?? 'processing'));
            $succeeded = in_array($gatewayStatus, ['success', 'successful', 'completed', 'paid'], true);
            $failed = in_array($gatewayStatus, ['failed', 'failure', 'reversed', 'cancelled'], true);

            $payout->forceFill([
                'status' => $succeeded ? PaymentStatus::SUCCESS
                    : ($failed ? PaymentStatus::FAILED : PaymentStatus::PROCESSING),
                'gateway_transfer_id' => $result['id'] ?? $result['reference'] ?? $result['transfer_code'] ?? $payout->reference,
                'paid_at' => $succeeded ? now() : null,
                'failure_reason' => $failed ? ($result['message'] ?? 'Gateway transfer failed') : null,
                'metadata' => array_merge($payout->metadata ?? [], [
                    'gateway_result' => $this->redactGatewayResult($result),
                    'gateway_reference' => $payout->reference,
                ]),
            ])->save();

            Log::info('Payout initiated', [
                'payout_id' => $payout->id,
                'organizer_id' => $organizer->id,
                'amount' => $amount,
                'gateway' => $gateway,
                'reference' => $payout->reference,
                'status' => $payout->status->value,
            ]);
        } catch (\Throwable $e) {
            $payout->forceFill([
                'status' => PaymentStatus::FAILED,
                'failure_reason' => $e->getMessage(),
            ])->save();
            Log::error('Payout gateway initiation failed', [
                'payout_id' => $payout->id,
                'organizer_id' => $organizer->id,
                'reference' => $payout->reference,
                'error' => $e->getMessage(),
            ]);
            throw $e;
        }

        return $payout->fresh();
    }

    /**
     * Query the gateway by our deterministic reference. Unknown /
     * not-found means the transfer never landed: the row stays FAILED
     * and the caller may re-attempt with the same reference.
     */
    public function reconcileByReference(OrganizerPayout $payout): OrganizerPayout
    {
        if (! $payout->reference) {
            return $payout;
        }
        $gateway = $payout->gateway instanceof \BackedEnum ? $payout->gateway->value : (string) $payout->gateway;
        try {
            $result = $this->paymentGatewayService->checkTransferStatus($gateway, $payout->reference);
        } catch (\Throwable $e) {
            if (! preg_match('/not found|no transfer|does not exist|404/i', $e->getMessage())) {
                Log::warning('Payout reconcile ambiguous; failing closed (no retry transfer)', [
                    'payout_id' => $payout->id, 'error' => $e->getMessage(),
                ]);
                $payout->forceFill(['status' => PaymentStatus::PENDING])->save();
                return $payout;
            }
            Log::info('Payout reconcile: gateway has no transfer for reference (safe to retry)', [
                'payout_id' => $payout->id, 'reference' => $payout->reference,
            ]);

            return $payout;
        }

        return $this->applyGatewayStatus($payout, $result);
    }

    /** Poll the gateway for a processing transfer and settle its status. */
    public function refreshTransferStatus(OrganizerPayout $payout): OrganizerPayout
    {
        if ($payout->status !== PaymentStatus::PROCESSING) {
            return $payout;
        }
        $gateway = $payout->gateway instanceof \BackedEnum ? $payout->gateway->value : (string) $payout->gateway;
        // Verify by OUR reference (Paystack /transfer/verify/{reference});
        // fall back to the gateway id for legacy rows.
        // Paystack verifies by reference; Flutterwave by transfer id.
        $lookup = $gateway === 'flutterwave' && $payout->gateway_transfer_id
            ? $payout->gateway_transfer_id
            : ($payout->reference ?: $payout->gateway_transfer_id);
        if (! $lookup) {
            return $payout;
        }
        try {
            $result = $this->paymentGatewayService->checkTransferStatus($gateway, $lookup);
        } catch (\Throwable $e) {
            Log::warning('Payout status refresh failed; keeping processing', [
                'payout_id' => $payout->id, 'error' => $e->getMessage(),
            ]);

            return $payout;
        }

        return $this->applyGatewayStatus($payout, $result);
    }

    private function applyGatewayStatus(OrganizerPayout $payout, array $result): OrganizerPayout
    {
        $status = strtolower((string) ($result['status'] ?? ''));
        if (in_array($status, ['success', 'successful', 'completed', 'paid'], true)) {
            $payout->forceFill([
                'status' => PaymentStatus::SUCCESS,
                'gateway_transfer_id' => $result['id'] ?? $result['transfer_code'] ?? $payout->gateway_transfer_id ?? $payout->reference,
                'paid_at' => now(),
                'failure_reason' => null,
                'metadata' => array_merge($payout->metadata ?? [], [
                    'gateway_result' => $this->redactGatewayResult($result),
                ]),
            ])->save();
        } elseif (in_array($status, ['failed', 'failure', 'reversed', 'cancelled'], true)) {
            $payout->forceFill([
                'status' => PaymentStatus::FAILED,
                'failure_reason' => $result['message'] ?? 'Gateway transfer failed',
                'metadata' => array_merge($payout->metadata ?? [], [
                    'gateway_result' => $this->redactGatewayResult($result),
                ]),
            ])->save();
        } elseif (in_array($status, ['processing', 'pending', 'queued'], true)
            && $payout->status === PaymentStatus::FAILED) {
            $payout->forceFill(['status' => PaymentStatus::PROCESSING, 'failure_reason' => null])->save();
        }

        return $payout->fresh();
    }

    /** Strip bank details from stored gateway payloads (last4 only). */
    private function redactGatewayResult(array $result): array
    {
        $walk = function ($value) use (&$walk) {
            if (! is_array($value)) {
                return $value;
            }
            foreach ($value as $key => $item) {
                if (in_array(strtolower((string) $key), ['account_number', 'bank_account_number'], true)) {
                    $digits = preg_replace('/\D/', '', (string) $item);
                    $value[$key] = $digits ? '••••'.substr($digits, -4) : null;
                } else {
                    $value[$key] = $walk($item);
                }
            }

            return $value;
        };

        return $walk($result);
    }
}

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
 * Idempotency: payout_idempotency_key is unique. A replay returns
 * the existing record without re-calling the gateway, EXCEPT when
 * the previous attempt failed — then the same record is re-attempted
 * (attempt_count incremented, new gateway reference). The
 * check-then-create race is closed by catching the unique violation
 * and returning the winner's row.
 */
class PayoutService
{
    public function __construct(
        private PaymentGatewayService $paymentGatewayService,
    ) {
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
    ): OrganizerPayout {
        $existing = OrganizerPayout::where('payout_idempotency_key', $idempotencyKey)->first();
        if ($existing && $existing->status !== PaymentStatus::FAILED) {
            Log::info("Payout with idempotency key {$idempotencyKey} already exists, returning existing payout");
            return $existing;
        }

        $this->assertNotBlocked($organizer, $gateway);

        if ($existing) {
            // Failed attempt: reuse the record and actually re-attempt.
            $payout = $existing;
            $payout->forceFill([
                'status' => PaymentStatus::PENDING,
                'failure_reason' => null,
                'reference' => 'PO-' . strtoupper(Str::random(12)),
                'attempt_count' => ($payout->attempt_count ?? 0) + 1,
                'last_attempt_at' => now(),
                'settlement_id' => $settlementId ?? $payout->settlement_id,
            ])->save();
        } else {
            try {
                $payout = OrganizerPayout::create([
                    'organizer_id' => $organizer->id,
                    'gateway' => $gateway,
                    'reference' => 'PO-' . strtoupper(Str::random(12)),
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
                    ],
                ]);
            } catch (QueryException $e) {
                $winner = OrganizerPayout::where('payout_idempotency_key', $idempotencyKey)->first();
                if ($winner) {
                    return $winner;
                }
                throw $e;
            }
        }

        try {
            $result = $this->paymentGatewayService->initiatePayout(
                $gateway,
                $amount,
                $bankDetails,
                $narration,
            );

            $gatewayStatus = strtolower((string) ($result['status'] ?? 'processing'));
            $succeeded = in_array($gatewayStatus, ['success', 'successful', 'completed', 'paid'], true);

            $payout->forceFill([
                'status' => $succeeded ? PaymentStatus::SUCCESS : PaymentStatus::PROCESSING,
                'gateway_transfer_id' => $result['id'] ?? $result['reference'] ?? $result['transfer_code'] ?? null,
                'paid_at' => $succeeded ? now() : null,
                'metadata' => array_merge($payout->metadata ?? [], ['gateway_result' => $result]),
            ])->save();

            Log::info('Payout initiated', [
                'payout_id' => $payout->id,
                'organizer_id' => $organizer->id,
                'amount' => $amount,
                'gateway' => $gateway,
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
                'error' => $e->getMessage(),
            ]);

            throw $e;
        }

        return $payout->fresh();
    }

    /**
     * Poll the gateway for a processing transfer and settle its
     * status. Returns the (possibly updated) record. No transfer
     * webhooks exist for either gateway integration, so this is the
     * reconciliation path (called by ProcessOrganizerPayoutJob).
     */
    public function refreshTransferStatus(OrganizerPayout $payout): OrganizerPayout
    {
        if ($payout->status !== PaymentStatus::PROCESSING || !$payout->gateway_transfer_id) {
            return $payout;
        }
        $gateway = $payout->gateway instanceof \BackedEnum ? $payout->gateway->value : (string) $payout->gateway;
        $result = $this->paymentGatewayService->checkTransferStatus($gateway, $payout->gateway_transfer_id);
        $status = strtolower((string) ($result['status'] ?? ''));

        if (in_array($status, ['success', 'successful', 'completed', 'paid'], true)) {
            $payout->forceFill([
                'status' => PaymentStatus::SUCCESS,
                'paid_at' => now(),
                'metadata' => array_merge($payout->metadata ?? [], ['gateway_result' => $result]),
            ])->save();
        } elseif (in_array($status, ['failed', 'failure', 'reversed', 'cancelled'], true)) {
            $payout->forceFill([
                'status' => PaymentStatus::FAILED,
                'failure_reason' => $result['message'] ?? 'Gateway transfer failed',
                'metadata' => array_merge($payout->metadata ?? [], ['gateway_result' => $result]),
            ])->save();
        }

        return $payout->fresh();
    }

    private function assertNotBlocked(Organizer $organizer, string $gateway): void
    {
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

        if ($gateway === 'paystack' && !$organizer->isPaystackConnected()) {
            throw new \RuntimeException('Organizer does not have Paystack connected.');
        }

        if ($gateway === 'flutterwave' && !$organizer->isFlutterwaveConnected()) {
            throw new \RuntimeException('Organizer does not have Flutterwave connected.');
        }
    }
}

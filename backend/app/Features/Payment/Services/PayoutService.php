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

        if ($existing && (int) $existing->organizer_id !== (int) $organizer->id) {
            throw new \RuntimeException('Payout idempotency key belongs to a different organizer.');
        }
        if ($existing && $existing->status === PaymentStatus::SUCCESS) {
            return $existing;
        }
        if ($existing && $existing->status === PaymentStatus::PROCESSING) {
            return $this->refreshTransferStatus($existing);
        }

        if ($existing) {
            // A retry may issue a NEW transfer, so it must be the
            // SAME transfer: gateway, amount, currency, destination
            // and settlement are pinned to the first attempt. A
            // changed bank/gateway on retry is exactly how a lost
            // first transfer becomes a double payment to a second
            // destination.
            $this->assertPinnedAttemptMatches($existing, $organizer, $amount, $gateway, $bankDetails, $settlementId);
            $gateway = $existing->gateway instanceof \BackedEnum
                ? $existing->gateway->value : (string) $existing->gateway;
            $amount = (float) $existing->amount;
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
            if (self::destinationFingerprint($bankDetails) === null) {
                throw new \RuntimeException(
                    'Payout bank details are incomplete (account_number and bank_code are required); '
                    .'refusing to start a transfer whose destination cannot be pinned for retries.'
                );
            }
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
                        // Pin the destination for retries without
                        // storing the account number itself.
                        'destination_fingerprint' => self::destinationFingerprint($bankDetails),
                        'bank_code' => $bankDetails['bank_code'] ?? null,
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
                'failure_reason' => $failed ? self::sanitizeFailureReason(
                    $result['message'] ?? 'Gateway transfer failed',
                    array_merge([$bankDetails['account_name'] ?? null], self::recipientNames($result))) : null,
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
            // Audit #57 residual: never persist/log the raw exception
            // text -- gateway messages can echo the recipient name
            // and full account number. Sanitized copy only; the
            // original exception still propagates to the caller.
            $safeReason = self::sanitizeFailureReason(
                $e->getMessage(), [$bankDetails['account_name'] ?? null]);
            $payout->forceFill([
                'status' => PaymentStatus::FAILED,
                'failure_reason' => $safeReason,
            ])->save();
            Log::error('Payout gateway initiation failed', [
                'payout_id' => $payout->id,
                'organizer_id' => $organizer->id,
                'reference' => $payout->reference,
                'error' => $safeReason,
            ]);
            throw $e;
        }

        return $payout->fresh();
    }

    /** Hash of bank code + account number; never the number itself. */
    public static function destinationFingerprint(array $bankDetails): ?string
    {
        $account = preg_replace('/\D/', '', (string) ($bankDetails['account_number'] ?? ''));
        $bankCode = trim((string) ($bankDetails['bank_code'] ?? ''));
        if ($account === '' || $bankCode === '') {
            return null;
        }

        return hash('sha256', $bankCode . '|' . $account);
    }

    /**
     * Reject a retry that changes anything about the first attempt.
     * Legacy rows created before destination pinning have no
     * fingerprint: sameness cannot be proven, so the retry fails
     * closed (reconcile + cancel + regenerate the settlement is the
     * recovery path once the gateway state is definitively failed).
     */
    private function assertPinnedAttemptMatches(
        OrganizerPayout $existing,
        Organizer $organizer,
        float $amount,
        string $gateway,
        array $bankDetails,
        ?string $settlementId,
    ): void {
        $pinnedGateway = $existing->gateway instanceof \BackedEnum
            ? $existing->gateway->value : (string) $existing->gateway;
        if (strtolower($gateway) !== strtolower($pinnedGateway)) {
            throw new \RuntimeException(
                "Payout retry gateway '{$gateway}' does not match the first attempt's gateway '{$pinnedGateway}'; refusing to switch gateways."
            );
        }
        if ((int) round($amount * 100) !== (int) round(((float) $existing->amount) * 100)) {
            throw new \RuntimeException(
                "Payout retry amount {$amount} does not match the first attempt's amount {$existing->amount}; refusing to change the amount."
            );
        }
        $currency = strtoupper((string) ($organizer->currency ?? 'NGN'));
        if ($existing->currency && strtoupper((string) $existing->currency) !== $currency) {
            throw new \RuntimeException(
                "Payout retry currency {$currency} does not match the first attempt's currency {$existing->currency}."
            );
        }
        if ($settlementId !== null && $existing->settlement_id !== null
            && (string) $settlementId !== (string) $existing->settlement_id) {
            throw new \RuntimeException('Payout retry settlement does not match the first attempt\'s settlement.');
        }
        $pinnedFingerprint = ($existing->metadata ?? [])['destination_fingerprint'] ?? null;
        $fingerprint = self::destinationFingerprint($bankDetails);
        if (! $pinnedFingerprint) {
            throw new \RuntimeException(
                'Payout retry destination cannot be verified against the first attempt '
                .'(no destination fingerprint recorded); failing closed. Reconcile the transfer, '
                .'then cancel and regenerate the settlement if it definitively failed.'
            );
        }
        if (! $fingerprint || ! hash_equals((string) $pinnedFingerprint, $fingerprint)) {
            throw new \RuntimeException(
                'Payout retry bank destination does not match the first attempt\'s destination; refusing to switch bank accounts.'
            );
        }
    }

    /**
     * Reconcile a failed/pending transfer against the gateway before
     * any re-attempt. Paystack verifies by our reference; Flutterwave
     * verifies by its numeric transfer ID ONLY — querying it with our
     * reference 404s even when the transfer exists, which previously
     * read as "safe to retry" and could double-pay. A Flutterwave
     * attempt with no recorded transfer ID is therefore AMBIGUOUS:
     * fail closed (PENDING, no new transfer) for manual reconciliation.
     * Paystack not-found by reference is definitive: the row stays
     * FAILED and the caller may re-attempt with the same reference.
     */
    public function reconcileByReference(OrganizerPayout $payout): OrganizerPayout
    {
        if (! $payout->reference && ! $payout->gateway_transfer_id) {
            return $payout;
        }
        $gateway = $payout->gateway instanceof \BackedEnum ? $payout->gateway->value : (string) $payout->gateway;

        if ($gateway === 'flutterwave') {
            $transferId = (string) ($payout->gateway_transfer_id ?? '');
            if ($transferId === '' || $transferId === (string) $payout->reference) {
                Log::warning('Payout reconcile ambiguous: Flutterwave attempt has no gateway transfer id; failing closed (no retry transfer)', [
                    'payout_id' => $payout->id, 'reference' => $payout->reference,
                ]);
                if ($payout->status === PaymentStatus::FAILED) {
                    $payout->forceFill(['status' => PaymentStatus::PENDING])->save();
                }

                return $payout->fresh();
            }
            $lookup = $transferId;
        } else {
            $lookup = (string) $payout->reference;
        }

        try {
            $result = $this->paymentGatewayService->checkTransferStatus($gateway, $lookup);
        } catch (\Throwable $e) {
            $notFound = (bool) preg_match('/not found|no transfer|does not exist|404/i', $e->getMessage());
            if (! $notFound || $gateway === 'flutterwave') {
                // Flutterwave not-found by transfer ID is not proof
                // the money never moved (wrong/rotated ID, list lag).
                Log::warning('Payout reconcile ambiguous; failing closed (no retry transfer)', [
                    'payout_id' => $payout->id, 'error' => self::sanitizeFailureReason($e->getMessage()),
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
        // Flutterwave status is by transfer ID only; querying it with
        // our reference is meaningless, so without an ID the transfer
        // stays PROCESSING for manual reconciliation (fail closed).
        if ($gateway === 'flutterwave'
            && (! $payout->gateway_transfer_id || (string) $payout->gateway_transfer_id === (string) $payout->reference)) {
            return $payout;
        }
        $lookup = $gateway === 'flutterwave'
            ? $payout->gateway_transfer_id
            : ($payout->reference ?: $payout->gateway_transfer_id);
        if (! $lookup) {
            return $payout;
        }
        try {
            $result = $this->paymentGatewayService->checkTransferStatus($gateway, $lookup);
        } catch (\Throwable $e) {
            Log::warning('Payout status refresh failed; keeping processing', [
                'payout_id' => $payout->id, 'error' => self::sanitizeFailureReason($e->getMessage()),
            ]);

            return $payout;
        }

        return $this->applyGatewayStatus($payout, $result);
    }

    private function applyGatewayStatus(OrganizerPayout $payout, array $result): OrganizerPayout
    {
        // A gateway record for a DIFFERENT reference must never
        // settle this payout; treat it as ambiguous.
        if (! empty($result['reference']) && $payout->reference
            && (string) $result['reference'] !== (string) $payout->reference) {
            Log::warning('Payout reconcile returned a different reference; failing closed', [
                'payout_id' => $payout->id,
                'expected_reference' => $payout->reference,
                'returned_reference' => (string) $result['reference'],
            ]);
            if ($payout->status === PaymentStatus::FAILED) {
                $payout->forceFill(['status' => PaymentStatus::PENDING])->save();
            }

            return $payout->fresh();
        }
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
                'failure_reason' => self::sanitizeFailureReason(
                    $result['message'] ?? 'Gateway transfer failed', self::recipientNames($result)),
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

    /**
     * Strip bank/recipient details from stored gateway payloads
     * (audit #57 residual): account numbers to last4, holder/
     * recipient names and contact details redacted at any depth,
     * chargeable secrets via GatewayResponseRedactor. Previously
     * only account_number keys were masked, so data.recipient.name
     * / details.account_name persisted verbatim in metadata.
     */
    private function redactGatewayResult(array $result): array
    {
        $names = self::recipientNames($result);
        $result = \App\Features\Payment\Support\GatewayResponseRedactor::redact($result);
        $walk = function ($value) use (&$walk, $names) {
            if (is_string($value)) {
                // Free-text leaves (gateway 'message' above all) can
                // embed the recipient name / account number even
                // when the structured name fields are redacted.
                return trim($value) === '' ? $value
                    : self::sanitizeFailureReason($value, $names);
            }
            if (! is_array($value)) {
                return $value;
            }
            foreach ($value as $key => $item) {
                $normalized = strtolower((string) $key);
                if (in_array($normalized, ['account_number', 'bank_account_number'], true)) {
                    $digits = preg_replace('/\D/', '', (string) $item);
                    $value[$key] = $digits ? '••••'.substr($digits, -4) : null;
                } elseif (self::isRecipientNameKey($normalized)
                    || in_array($normalized, ['email', 'phone', 'phone_number', 'mobile'], true)) {
                    $value[$key] = $item === null ? null : '[redacted]';
                } else {
                    $value[$key] = $walk($item);
                }
            }

            return $value;
        };

        return $walk($result);
    }

    /** Keys carrying a person/holder name in gateway payloads. */
    private static function isRecipientNameKey(string $normalizedKey): bool
    {
        if ($normalizedKey === 'bank_name') {
            return false; // institution, not a person
        }

        return $normalizedKey === 'name'
            || str_ends_with($normalizedKey, '_name');
    }

    /** Holder/recipient name values anywhere in a gateway result. */
    private static function recipientNames(array $result): array
    {
        $names = [];
        $walk = function ($value) use (&$walk, &$names) {
            if (! is_array($value)) {
                return;
            }
            foreach ($value as $key => $item) {
                if (is_string($item) && trim($item) !== ''
                    && self::isRecipientNameKey(strtolower((string) $key))) {
                    $names[] = trim($item);
                } else {
                    $walk($item);
                }
            }
        };
        $walk($result);

        return $names;
    }

    /**
     * Failure text safe to persist/log: known recipient names
     * removed, long digit runs (account numbers) masked to last4,
     * emails/IPs/SQL masked via AuditSanitizer, length capped.
     */
    public static function sanitizeFailureReason(?string $message, array $knownNames = []): string
    {
        $message = trim((string) $message);
        if ($message === '') {
            return 'Gateway transfer failed';
        }
        foreach ($knownNames as $name) {
            if (is_string($name) && trim($name) !== '') {
                $message = str_ireplace(trim($name), '[redacted]', $message);
            }
        }
        $message = \App\Support\AuditSanitizer::sanitizeString($message);
        $message = preg_replace_callback('/\d[\d\s-]{5,}\d/', function ($m) {
            $digits = preg_replace('/\D/', '', $m[0]);

            return '***'.substr($digits, -4);
        }, $message) ?? $message;

        return substr($message, 0, 300);
    }
}

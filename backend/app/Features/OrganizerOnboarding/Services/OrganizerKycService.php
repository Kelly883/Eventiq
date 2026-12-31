<?php

namespace App\Features\OrganizerOnboarding\Services;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck;
use App\Features\OrganizerOnboarding\Providers\HttpIdentityProvider;
use App\Features\OrganizerOnboarding\Providers\IdentityVerificationProvider;
use App\Features\OrganizerOnboarding\Providers\SandboxIdentityProvider;
use App\Models\Organizer;
use Illuminate\Validation\ValidationException;

/**
 * Tier 2 identity (BVN/NIN), Tier 3 KYB (CAC/TIN) and AML screening.
 *
 * Privacy invariants: raw BVN/NIN/CAC/TIN and date of birth are used
 * for the provider call only — never stored, logged or returned.
 * Persisted: last4, HMAC-SHA256 hash (duplicate detection), provider,
 * reference, match booleans, risk level, timestamps. Consent is
 * required by the controller before any provider call.
 */
class OrganizerKycService
{
    /** Organizer columns an identity attempt may mutate. */
    private const IDENTITY_FIELDS = [
        'kyc_status', 'identity_type', 'identity_last4', 'identity_hash',
        'identity_provider', 'identity_reference', 'identity_verified_at',
        'identity_expires_at', 'verification_tier',
    ];

    /** Organizer columns a KYB attempt may mutate. */
    private const KYB_FIELDS = [
        'kyb_status', 'business_name', 'business_type', 'cac_last4',
        'cac_hash', 'tin_last4', 'tin_hash', 'kyb_provider',
        'kyb_reference', 'kyb_verified_at', 'kyb_expires_at',
        'verification_tier',
    ];

    public function __construct(
        private OrganizerVerificationService $verification,
        private AuditLogService $auditLogService,
    ) {
    }

    public function provider(): IdentityVerificationProvider
    {
        return config('organizer.kyc.provider', 'sandbox') === 'http'
            ? app(HttpIdentityProvider::class)
            : app(SandboxIdentityProvider::class);
    }

    /** Sandbox must never grant real verification in production. */
    public function assertProviderUsable(): void
    {
        if ($this->provider() instanceof SandboxIdentityProvider
            && app()->environment('production')
            && ! config('organizer.kyc.allow_sandbox_in_production')) {
            abort(response()->json([
                'error' => 'kyc_provider_not_configured',
                'message' => 'Identity verification is not available yet because no verification provider is configured.',
            ], 503));
        }
    }

    public static function subjectHash(string $type, string $number): string
    {
        $digits = preg_replace('/\D/', '', $number) ?? '';

        return hash_hmac('sha256', $type.'|'.$digits, (string) config('app.key'));
    }

    /**
     * Tier 2: verify BVN/NIN. Requires Tier 1 first (phone+bank), so
     * the identity name can be cross-checked against the bank name.
     *
     * @return array{check:OrganizerVerificationCheck,status:string}
     */
    public function verifyIdentity(Organizer $organizer, string $type, string $number,
        string $legalName, string $dateOfBirth, ?string $actorUserId = null): array
    {
        // Decide on current DB state, not a possibly stale
        // in-memory instance (replay/AML-staleness checks below).
        if ($organizer->exists) {
            $organizer->refresh();
        }
        if ($this->verification->tier($organizer) < 1) {
            throw ValidationException::withMessages([
                'identity' => ['Complete Tier 1 (phone + bank verification) before identity verification.'],
            ]);
        }
        $hash = self::subjectHash($type, $number);

        // Idempotent replay / self-heal: this organizer already
        // verified THIS identity (hash match proves the same
        // number was supplied; consent is enforced by the
        // controller). A previous attempt may have died after
        // the identity save but before AML screening or tier
        // sync — heal those instead of calling the provider
        // again and stacking duplicate passed check rows.
        if (($organizer->kyc_status ?? null) === 'verified'
            && ($organizer->identity_type ?? null) === $type
            && is_string($organizer->identity_hash)
            && hash_equals($organizer->identity_hash, $hash)
            && ($organizer->identity_expires_at === null || $organizer->identity_expires_at->isFuture())) {
            $this->verification->syncTier($organizer);
            if ($this->amlStaleSince($organizer, $organizer->identity_verified_at)) {
                $this->screenAml($organizer->fresh() ?? $organizer, [$legalName], $actorUserId);
            }
            $check = OrganizerVerificationCheck::query()
                ->where('organizer_id', $organizer->id)
                ->where('type', 'identity_'.$type)
                ->where('status', 'passed')
                ->where('subject_hash', $hash)
                ->latest('id')->first()
                ?? $this->record($organizer, 'identity_'.$type, [
                    'status' => 'passed', 'reference' => $organizer->identity_reference,
                    'name_match' => true, 'dob_match' => true, 'risk_level' => null,
                    'result_code' => 'reconciled_existing_verification',
                ], $number, $hash, ['legal_name_supplied' => true, 'age_verified' => true]);

            return ['check' => $check, 'status' => 'passed'];
        }

        $this->assertProviderUsable();
        $this->assertAttemptBudget($organizer, 'identity_'.$type);
        $duplicate = Organizer::query()
            ->where('identity_hash', $hash)->whereKeyNot($organizer->id)
            ->where('kyc_status', 'verified')->exists();

        $result = $duplicate
            ? ['status' => 'manual_review', 'reference' => null, 'name' => null,
                'name_match' => null, 'dob_match' => null, 'risk_level' => 'high',
                'result_code' => 'duplicate_identity']
            : $this->provider()->verifyIdentity($type, $number, $legalName, $dateOfBirth);

        // Cross-checks the provider cannot do for us: provider-held
        // name vs supplied legal name, and vs the verified bank name.
        if ($result['status'] === 'passed') {
            $providerName = (string) ($result['name'] ?? '');
            $nameOk = $providerName === ''
                ? (bool) ($result['name_match'] ?? false)
                : $this->verification->namesMatch($legalName, $providerName);
            $bankOk = empty($organizer->bank_account_name)
                || $this->verification->namesMatch($legalName, (string) $organizer->bank_account_name);
            if (! $nameOk || ($result['dob_match'] ?? true) === false) {
                $result = array_merge($result, ['status' => 'failed', 'result_code' => 'identity_mismatch']);
            } elseif (! $bankOk) {
                $result = array_merge($result, ['status' => 'manual_review',
                    'result_code' => 'bank_name_mismatch', 'risk_level' => 'medium']);
            }
        }

        // Autocommit sequence with compensation (Neon pooler
        // 25P02 class): check row + organizer fields are separate
        // statements, so snapshot first; a failure before the
        // identity state lands restores the snapshot and removes
        // the check row, leaving a clean retry (no passed check
        // with stale organizer fields, no duplicate rows).
        $snapshot = $organizer->only(self::IDENTITY_FIELDS);
        $check = null;
        try {
            $check = $this->record($organizer, 'identity_'.$type, $result, $number, $hash, [
                'legal_name_supplied' => true,
                'age_verified' => true, // controller enforces 18+
            ]);

            if ($result['status'] === 'passed') {
                $this->savepointWrapped(fn () => $this->applyIdentityPass(
                    $organizer, $type, $number, $hash, $result, $actorUserId));
            } else {
                // Audit #50: a failed/manual/provider-error attempt
                // must not downgrade an existing unexpired verified
                // identity -- record the attempt (check row above)
                // and keep the verified status/tier.
                if (! $this->hasUnexpiredVerified($snapshot, 'kyc_status', 'identity_expires_at')) {
                    $organizer->forceFill([
                        'kyc_status' => $result['status'] === 'manual_review' ? 'manual_review' : 'failed',
                    ])->save();
                }
                $this->audit('organizer.kyc_'.$result['status'], $organizer, $actorUserId, [
                    'type' => $type, 'result_code' => $result['result_code'],
                    'identity_last4' => substr(preg_replace('/\D/', '', $number) ?? '', -4),
                ]);
            }
        } catch (\Illuminate\Database\UniqueConstraintViolationException $e) {
            // Lost the duplicate race (audit 2026-12-30 #8): the
            // partial unique index on verified identity_hash is the
            // atomic claim. Land as manual_review, not a 500 and
            // never as verified.
            $this->compensate($organizer, $snapshot, $check);
            $check = $this->recordDuplicateRace($organizer, 'identity_'.$type, $number, $hash,
                'duplicate_identity', $actorUserId, 'kyc_status', $snapshot);

            return ['check' => $check, 'status' => 'manual_review'];
        } catch (\Throwable $e) {
            $this->compensate($organizer, $snapshot, $check);
            throw $e;
        }

        if ($result['status'] === 'passed') {
            // Identity state is landed and consistent on its own
            // (Tier 2 payouts stay blocked until AML is clear).
            // If screening fails, the replay path above heals it
            // on retry without a duplicate identity check.
            $this->screenAml($organizer->fresh(), [$legalName], $actorUserId);
        }

        return ['check' => $check, 'status' => $result['status']];
    }

    /**
     * Tier 3: KYB — CAC registration + TIN + directors. Requires
     * Tier 2. Business/directors are AML-screened on pass.
     */
    public function verifyBusiness(Organizer $organizer, array $data, ?string $actorUserId = null): array
    {
        if ($organizer->exists) {
            $organizer->refresh();
        }
        if ($this->verification->tier($organizer) < 2) {
            throw ValidationException::withMessages([
                'business' => ['Complete Tier 2 (BVN/NIN identity verification) before business verification.'],
            ]);
        }
        $cacHash = self::subjectHash('cac', $data['cacNumber']);

        // Idempotent replay / self-heal, as in verifyIdentity:
        // same CAC already verified for this organizer — heal
        // tier/AML instead of a fresh provider call + duplicate
        // passed check row.
        if (($organizer->kyb_status ?? null) === 'verified'
            && is_string($organizer->cac_hash)
            && hash_equals($organizer->cac_hash, $cacHash)
            && ($organizer->kyb_expires_at === null || $organizer->kyb_expires_at->isFuture())) {
            $this->verification->syncTier($organizer);
            if ($this->amlStaleSince($organizer, $organizer->kyb_verified_at)) {
                $this->screenAml($organizer->fresh() ?? $organizer,
                    array_merge([$data['businessName']], $data['directors'] ?? []), $actorUserId);
            }
            $check = OrganizerVerificationCheck::query()
                ->where('organizer_id', $organizer->id)
                ->where('type', 'business_kyb')
                ->where('status', 'passed')
                ->where('subject_hash', $cacHash)
                ->latest('id')->first()
                ?? $this->record($organizer, 'business_kyb', [
                    'status' => 'passed', 'reference' => $organizer->kyb_reference,
                    'name_match' => true, 'dob_match' => null, 'risk_level' => null,
                    'result_code' => 'reconciled_existing_verification',
                ], $data['cacNumber'], $cacHash, [
                    'business_name' => $data['businessName'],
                    'business_type' => $data['businessType'] ?? null,
                ]);

            return ['check' => $check, 'status' => 'passed'];
        }

        $this->assertProviderUsable();
        $this->assertAttemptBudget($organizer, 'business_kyb');
        $duplicate = Organizer::query()
            ->where('cac_hash', $cacHash)->whereKeyNot($organizer->id)
            ->where('kyb_status', 'verified')->exists();

        $result = $duplicate
            ? ['status' => 'manual_review', 'reference' => null, 'name' => null,
                'name_match' => null, 'dob_match' => null, 'risk_level' => 'high',
                'result_code' => 'duplicate_business']
            : $this->provider()->verifyBusiness(
                $data['cacNumber'], $data['tin'], $data['businessName'], $data['directors'] ?? []
            );
        if ($result['status'] === 'passed' && ! empty($result['name'])
            && ! $this->verification->namesMatch($data['businessName'], (string) $result['name'])) {
            $result = array_merge($result, ['status' => 'manual_review',
                'result_code' => 'business_name_mismatch', 'risk_level' => 'medium']);
        }

        $snapshot = $organizer->only(self::KYB_FIELDS);
        $check = null;
        try {
            $check = $this->record($organizer, 'business_kyb', $result, $data['cacNumber'], $cacHash, [
                'business_name' => $data['businessName'],
                'business_type' => $data['businessType'] ?? null,
                'tin_last4' => substr(preg_replace('/\D/', '', $data['tin']) ?? '', -4),
                'tin_hash' => self::subjectHash('tin', $data['tin']),
                'directors' => array_values($data['directors'] ?? []),
                'registered_address_supplied' => ! empty($data['registeredAddress'] ?? null),
            ]);

            if ($result['status'] === 'passed') {
                $this->savepointWrapped(fn () => $this->applyKybPass(
                    $organizer, $data, $cacHash, $result, $actorUserId));
            } else {
                // Audit #50, as identity above.
                if (! $this->hasUnexpiredVerified($snapshot, 'kyb_status', 'kyb_expires_at')) {
                    $organizer->forceFill([
                        'kyb_status' => $result['status'] === 'manual_review' ? 'manual_review' : 'failed',
                    ])->save();
                }
                $this->audit('organizer.kyb_'.$result['status'], $organizer, $actorUserId, [
                    'result_code' => $result['result_code'],
                    'cac_last4' => substr(preg_replace('/\D/', '', $data['cacNumber']) ?? '', -4),
                ]);
            }
        } catch (\Illuminate\Database\UniqueConstraintViolationException $e) {
            // Duplicate CAC race lost at the partial unique index
            // (audit 2026-12-30 #8): manual_review, never verified.
            $this->compensate($organizer, $snapshot, $check);
            $check = $this->recordDuplicateRace($organizer, 'business_kyb', $data['cacNumber'], $cacHash,
                'duplicate_business', $actorUserId, 'kyb_status', $snapshot);

            return ['check' => $check, 'status' => 'manual_review'];
        } catch (\Throwable $e) {
            $this->compensate($organizer, $snapshot, $check);
            throw $e;
        }

        if ($result['status'] === 'passed') {
            // As in verifyIdentity: KYB state is consistent alone;
            // a screening failure heals via the replay path.
            $this->screenAml($organizer->fresh(),
                array_merge([$data['businessName']], $data['directors'] ?? []), $actorUserId);
        }

        return ['check' => $check, 'status' => $result['status']];
    }

    /**
     * AML screening hook (phase D): sanctions/PEP/adverse-media via
     * the provider. Hit/review blocks payouts centrally until an
     * admin clears it; clear stamps an expiry for periodic rescreen.
     */
    public function screenAml(Organizer $organizer, array $names, ?string $actorUserId = null): array
    {
        $this->assertProviderUsable();
        $names = array_values(array_filter(array_map(
            fn ($n) => trim((string) $n), $names
        )));
        if ($names === []) {
            $names = [(string) ($organizer->business_name ?: $organizer->displayName)];
        }
        $result = $this->provider()->screenAml($names);
        $check = $this->record($organizer, 'aml_screening', $result, null, null, [
            'subjects_screened' => count($names),
        ]);

        $status = match ($result['status']) {
            'passed' => 'clear',
            'manual_review' => 'review',
            'failed' => 'hit',
            default => 'review', // provider error: fail closed to review
        };
        try {
            $organizer->forceFill([
                'aml_status' => $status,
                'aml_risk_level' => $result['risk_level'] ?? null,
                'aml_screened_at' => now(),
                'aml_expires_at' => $status === 'clear'
                    ? now()->addMonths((int) config('organizer.kyc.aml_valid_months', 6)) : null,
            ])->save();
        } catch (\Throwable $e) {
            // No stranded screening row with stale AML fields:
            // remove the check so a retry re-screens cleanly
            // instead of stacking duplicate AML rows.
            $this->compensate($organizer, null, $check);
            throw $e;
        }
        $this->audit('organizer.aml_'.$status, $organizer, $actorUserId, [
            'result_code' => $result['result_code'],
            'risk_level' => $result['risk_level'] ?? null,
            'subjects_screened' => count($names),
        ]);

        return ['check' => $check, 'status' => $status];
    }

    /** Whether a snapshot holds an unexpired verified status. */
    private function hasUnexpiredVerified(array $snapshot, string $statusField, string $expiryField): bool
    {
        if (($snapshot[$statusField] ?? null) !== 'verified') {
            return false;
        }
        $expiry = $snapshot[$expiryField] ?? null;

        return $expiry === null
            || (method_exists($expiry, 'isFuture') ? $expiry->isFuture() : strtotime((string) $expiry) > time());
    }

    /**
     * Audit #51: a manual-review decision must not land stale
     * effects. Refuse when a newer check of the same family exists
     * for this organizer (newer verification, AML screening or
     * attempt supersedes this one), or when the organizer is
     * currently verified under a different subject than this check
     * (approving would resurrect the old identity/business,
     * rejecting would downgrade the current one).
     */
    private function assertReviewFresh(OrganizerVerificationCheck $check, Organizer $organizer): void
    {
        $family = str_starts_with($check->type, 'identity_')
            ? fn ($q) => $q->where('type', 'like', 'identity_%')
            : fn ($q) => $q->where('type', $check->type);
        $newerExists = OrganizerVerificationCheck::query()
            ->where('organizer_id', $organizer->id)
            ->where('id', '>', $check->id)
            ->where($family)
            ->exists();
        if ($newerExists) {
            throw ValidationException::withMessages([
                'check' => ['This check has been superseded by a newer verification check and can no longer be decided.'],
            ]);
        }
        // Audit #51 residual: an admin revoke writes no newer check
        // row, so the superseded-check guard above cannot see it.
        // Approving a pre-revoke manual_review check would resurrect
        // the revoked identity/KYB (and rejecting would overwrite
        // 'revoked'). A fresh attempt after revocation moves the
        // status to manual_review/failed/verified, so 'revoked' here
        // means this check predates the revocation: refuse both
        // decisions; the organizer must re-verify from scratch.
        if (str_starts_with($check->type, 'identity_')
            && ($organizer->kyc_status ?? null) === 'revoked') {
            throw ValidationException::withMessages([
                'check' => ['Identity verification was revoked after this check was created; it can no longer be decided. The organizer must re-verify.'],
            ]);
        }
        if ($check->type === 'business_kyb'
            && ($organizer->kyb_status ?? null) === 'revoked') {
            throw ValidationException::withMessages([
                'check' => ['Business verification was revoked after this check was created; it can no longer be decided. The organizer must re-verify.'],
            ]);
        }
        if (str_starts_with($check->type, 'identity_')
            && ($organizer->kyc_status ?? null) === 'verified'
            && ($organizer->identity_hash ?? null) !== $check->subject_hash) {
            throw ValidationException::withMessages([
                'check' => ['The organizer is already verified under a different identity; this stale check can no longer be decided.'],
            ]);
        }
        if ($check->type === 'business_kyb'
            && ($organizer->kyb_status ?? null) === 'verified'
            && ($organizer->cac_hash ?? null) !== $check->subject_hash) {
            throw ValidationException::withMessages([
                'check' => ['The organizer is already verified under a different business; this stale check can no longer be decided.'],
            ]);
        }
    }

    /** Admin decision on a manual_review check (phase F). */
    public function reviewCheck(OrganizerVerificationCheck $check, string $decision,
        string $reason, string $adminUserId): OrganizerVerificationCheck
    {
        // Autocommit with conditional claim (Neon pooler 25P02
        // shape): the status transition is one UPDATE keyed on
        // manual_review, so a concurrent decision cannot both
        // land; organizer effects follow as own statements.
        \App\Support\AbortedConnectionGuard::clear('admin.organizer_kyc_review', $adminUserId);
        return (function () use ($check, $decision, $reason, $adminUserId) {
            $locked = OrganizerVerificationCheck::whereKey($check->id)->firstOrFail();
            $organizer = Organizer::whereKey($locked->organizer_id)->firstOrFail();
            if ($locked->status !== 'manual_review') {
                // Idempotent retry / self-heal: an earlier attempt
                // may have claimed the decision (conditional
                // UPDATE below) and then died before the organizer
                // effects landed. Repeating the SAME decision
                // re-applies any missing effects; a conflicting
                // decision is still refused.
                $recorded = $locked->status === 'passed' ? 'approve'
                    : ($locked->status === 'rejected' ? 'reject' : null);
                if ($recorded === null || $recorded !== $decision) {
                    throw ValidationException::withMessages([
                        'check' => ['Only checks awaiting manual review can be decided.'],
                    ]);
                }
                if (! $this->reviewEffectsApplied($locked, $organizer, $decision === 'approve')) {
                    $this->assertReviewFresh($locked, $organizer);
                    $this->applyReviewEffects($locked, $organizer, $decision === 'approve', $adminUserId);
                    $this->verification->syncTier($organizer->fresh() ?? $organizer);
                    $this->audit('organizer.verification_check_'.$decision, $organizer, $adminUserId, [
                        'check_id' => $locked->id, 'type' => $locked->type,
                        'reason' => $reason, 'healed_retry' => true,
                    ]);
                }

                return $locked->fresh();
            }
            $approved = $decision === 'approve';
            $this->assertReviewFresh($locked, $organizer);
            if ($approved && $locked->subject_hash) {
                // Approving a duplicate must not verify a second
                // organizer on one identity/business (audit
                // 2026-12-30 #8); the partial unique index is the
                // backstop, this keeps the check in manual_review
                // with a clean refusal instead of a 500.
                $duplicate = str_starts_with($locked->type, 'identity_')
                    ? Organizer::query()->where('identity_hash', $locked->subject_hash)
                        ->where('kyc_status', 'verified')->whereKeyNot($organizer->id)->exists()
                    : ($locked->type === 'business_kyb'
                        ? Organizer::query()->where('cac_hash', $locked->subject_hash)
                            ->where('kyb_status', 'verified')->whereKeyNot($organizer->id)->exists()
                        : false);
                if ($duplicate) {
                    throw ValidationException::withMessages([
                        'check' => ['Another organizer is already verified with this identity/business; this check cannot be approved.'],
                    ]);
                }
            }
            $claimed = OrganizerVerificationCheck::whereKey($locked->id)
                ->where('status', 'manual_review')
                ->update([
                    'status' => $approved ? 'passed' : 'rejected',
                    'reviewed_by' => $adminUserId,
                    'reviewed_at' => now(),
                    'review_note' => $reason,
                ]);
            if ($claimed !== 1) {
                throw ValidationException::withMessages([
                    'check' => ['Only checks awaiting manual review can be decided.'],
                ]);
            }
            $locked->refresh();
            $this->applyReviewEffects($locked, $organizer, $approved, $adminUserId);
            $this->verification->syncTier($organizer->fresh());
            $this->audit('organizer.verification_check_'.$decision, $organizer, $adminUserId, [
                'check_id' => $locked->id, 'type' => $locked->type, 'reason' => $reason,
            ]);

            return $locked->fresh();
        })();
    }

    /** Organizer-side effects of an admin review decision. */
    private function applyReviewEffects(OrganizerVerificationCheck $locked, Organizer $organizer,
        bool $approved, string $adminUserId): void
    {
        if ($approved && str_starts_with($locked->type, 'identity_')) {
            $this->applyIdentityPass($organizer, substr($locked->type, 9), null,
                (string) $locked->subject_hash,
                ['reference' => $locked->reference], $adminUserId, $locked->subject_last4);
        } elseif ($approved && $locked->type === 'business_kyb') {
            $meta = (array) $locked->metadata;
            $this->applyKybPass($organizer, [
                'businessName' => $meta['business_name'] ?? $organizer->displayName,
                'businessType' => $meta['business_type'] ?? null,
                'cacNumber' => null, 'tin' => null,
            ], (string) $locked->subject_hash,
                ['reference' => $locked->reference], $adminUserId,
                $locked->subject_last4, $meta);
        } elseif ($approved && $locked->type === 'aml_screening') {
            $organizer->forceFill([
                'aml_status' => 'clear', 'aml_screened_at' => now(),
                'aml_expires_at' => now()->addMonths((int) config('organizer.kyc.aml_valid_months', 6)),
            ])->save();
        } elseif (! $approved) {
            if (str_starts_with($locked->type, 'identity_')) {
                $organizer->forceFill(['kyc_status' => 'rejected'])->save();
            } elseif ($locked->type === 'business_kyb') {
                $organizer->forceFill(['kyb_status' => 'rejected'])->save();
            } elseif ($locked->type === 'aml_screening') {
                // Rejected AML review = confirmed concern: stays hit.
                $organizer->forceFill(['aml_status' => 'hit'])->save();
            }
        }
    }

    /** Whether a recorded decision's organizer effects already landed. */
    private function reviewEffectsApplied(OrganizerVerificationCheck $check, Organizer $organizer, bool $approved): bool
    {
        if ($approved && str_starts_with($check->type, 'identity_')) {
            return ($organizer->kyc_status ?? null) === 'verified'
                && ($organizer->identity_hash ?? null) === $check->subject_hash;
        }
        if ($approved && $check->type === 'business_kyb') {
            return ($organizer->kyb_status ?? null) === 'verified'
                && ($organizer->cac_hash ?? null) === $check->subject_hash;
        }
        if ($approved && $check->type === 'aml_screening') {
            return ($organizer->aml_status ?? null) === 'clear';
        }
        if (! $approved && str_starts_with($check->type, 'identity_')) {
            return ($organizer->kyc_status ?? null) === 'rejected';
        }
        if (! $approved && $check->type === 'business_kyb') {
            return ($organizer->kyb_status ?? null) === 'rejected';
        }
        if (! $approved && $check->type === 'aml_screening') {
            return ($organizer->aml_status ?? null) === 'hit';
        }

        return true;
    }

    /**
     * Run a write that may lose a duplicate-identity unique-index
     * race. In autocommit a unique violation poisons nothing, but
     * inside a caller transaction Postgres aborts the whole
     * transaction (25P02) and the manual_review compensation
     * below could no longer write. Savepoint-wrap when a
     * transaction exists so the failure rolls back to the
     * savepoint only (same pattern as EventController::
     * essentialInsert); SQLite needs no such recovery but
     * supports savepoints identically.
     */
    private function savepointWrapped(callable $write): void
    {
        $db = \Illuminate\Support\Facades\DB::connection();
        if ($db->transactionLevel() === 0
            || ! in_array($db->getDriverName(), ['pgsql', 'sqlite'], true)) {
            $write();

            return;
        }
        $name = 'kyc_race_'.bin2hex(random_bytes(6));
        $db->statement("SAVEPOINT {$name}");
        try {
            $write();
            $db->statement("RELEASE SAVEPOINT {$name}");
        } catch (\Throwable $e) {
            try {
                $db->statement("ROLLBACK TO SAVEPOINT {$name}");
                $db->statement("RELEASE SAVEPOINT {$name}");
            } catch (\Throwable) {
            }
            throw $e;
        }
    }

    private function applyIdentityPass(Organizer $organizer, string $type, ?string $number,
        string $hash, array $result, ?string $actorUserId, ?string $last4 = null): void
    {
        $organizer->forceFill([
            'kyc_status' => 'verified',
            'identity_type' => $type,
            'identity_last4' => $last4 ?? substr(preg_replace('/\D/', '', (string) $number) ?? '', -4),
            'identity_hash' => $hash,
            'identity_provider' => $this->provider()->name(),
            'identity_reference' => $result['reference'] ?? null,
            'identity_verified_at' => now(),
            'identity_expires_at' => now()->addMonths((int) config('organizer.kyc.identity_valid_months', 12)),
        ]);
        // verification_tier in the same single UPDATE: no window
        // where identity is verified but the tier cache is stale.
        $organizer->forceFill(['verification_tier' => $this->verification->tier($organizer)])->save();
        $this->audit('organizer.kyc_verified', $organizer, $actorUserId, [
            'type' => $type, 'identity_last4' => $organizer->identity_last4,
            'provider' => $this->provider()->name(),
        ]);
    }

    private function applyKybPass(Organizer $organizer, array $data, string $cacHash,
        array $result, ?string $actorUserId, ?string $cacLast4 = null, ?array $meta = null): void
    {
        $tinHash = $meta['tin_hash']
            ?? (! empty($data['tin']) ? self::subjectHash('tin', $data['tin']) : null);
        $organizer->forceFill([
            'kyb_status' => 'verified',
            'business_name' => $data['businessName'],
            'business_type' => $data['businessType'] ?? null,
            'cac_last4' => $cacLast4 ?? substr(preg_replace('/\D/', '', (string) ($data['cacNumber'] ?? '')) ?? '', -4),
            'cac_hash' => $cacHash,
            'tin_last4' => $meta['tin_last4']
                ?? (! empty($data['tin']) ? substr(preg_replace('/\D/', '', $data['tin']) ?? '', -4) : null),
            'tin_hash' => $tinHash,
            'kyb_provider' => $this->provider()->name(),
            'kyb_reference' => $result['reference'] ?? null,
            'kyb_verified_at' => now(),
            'kyb_expires_at' => now()->addMonths((int) config('organizer.kyc.kyb_valid_months', 12)),
        ]);
        $organizer->forceFill(['verification_tier' => $this->verification->tier($organizer)])->save();
        $this->audit('organizer.kyb_verified', $organizer, $actorUserId, [
            'business_name' => $data['businessName'],
            'cac_last4' => $organizer->cac_last4,
            'provider' => $this->provider()->name(),
        ]);
    }

    /**
     * Land a lost duplicate race as manual_review: fresh check row
     * (the passed row was compensated away) + organizer status.
     * The hash is NOT written to the organizer row, so the partial
     * unique index stays satisfied by the winner alone.
     */
    private function recordDuplicateRace(Organizer $organizer, string $type, ?string $number,
        string $hash, string $resultCode, ?string $actorUserId, string $statusField,
        array $snapshot = []): OrganizerVerificationCheck
    {
        $check = $this->record($organizer, $type, [
            'status' => 'manual_review', 'reference' => null,
            'name_match' => null, 'dob_match' => null, 'risk_level' => 'high',
            'result_code' => $resultCode,
        ], $number, $hash, ['duplicate_race' => true]);
        // Audit #50 residual: losing the duplicate race is a failed
        // attempt, so it must not downgrade an existing unexpired
        // verified identity/KYB (compensate() already restored the
        // snapshot). Only the check row records the attempt then.
        $expiryField = $statusField === 'kyc_status' ? 'identity_expires_at' : 'kyb_expires_at';
        if (! $this->hasUnexpiredVerified($snapshot, $statusField, $expiryField)) {
            $organizer->forceFill([$statusField => 'manual_review'])->save();
        }
        $this->audit('organizer.'.($statusField === 'kyc_status' ? 'kyc' : 'kyb').'_manual_review',
            $organizer, $actorUserId, ['type' => $type, 'result_code' => $resultCode]);

        return $check;
    }

    private function record(Organizer $organizer, string $type, array $result,
        ?string $number, ?string $hash, array $metadata): OrganizerVerificationCheck
    {
        // organizer_verification_checks is migration-guaranteed
        // (2026_12_28_000005): no Schema probe in the submit path.
        return OrganizerVerificationCheck::create([
            'organizer_id' => $organizer->id,
            'type' => $type,
            'provider' => $this->provider()->name(),
            'status' => $result['status'] === 'error' ? 'error' : $result['status'],
            'reference' => $result['reference'] ?? null,
            'subject_last4' => $number === null ? null
                : substr(preg_replace('/\D/', '', $number) ?? '', -4),
            'subject_hash' => $hash,
            'name_match' => $result['name_match'] ?? null,
            'dob_match' => $result['dob_match'] ?? null,
            'risk_level' => $result['risk_level'] ?? null,
            'result_code' => $result['result_code'] ?? null,
            'metadata' => $metadata,
            'expires_at' => $result['status'] === 'passed'
                ? now()->addMonths((int) config('organizer.kyc.identity_valid_months', 12)) : null,
        ]);
    }

    private function assertAttemptBudget(Organizer $organizer, string $type): void
    {
        $max = (int) config('organizer.kyc.max_attempts_per_day', 5);
        $recent = OrganizerVerificationCheck::query()
            ->where('organizer_id', $organizer->id)
            ->where('type', 'like', explode('_', $type)[0].'%')
            ->whereIn('status', ['failed', 'manual_review', 'error', 'rejected'])
            ->where('created_at', '>=', now()->subDay())
            ->count();
        if ($recent >= $max) {
            abort(response()->json([
                'error' => 'too_many_verification_attempts',
                'message' => 'Too many verification attempts. Please try again tomorrow or contact support.',
            ], 429));
        }
    }

    /**
     * Best-effort compensation for a failed autocommit sequence:
     * restore the organizer snapshot (when given) and remove the
     * check row this attempt created, so a retry starts clean.
     * Failures here are logged, never masking the original error;
     * the replay paths additionally self-heal any residue.
     */
    private function compensate(Organizer $organizer, ?array $snapshot, ?OrganizerVerificationCheck $check): void
    {
        if ($check !== null) {
            try {
                $check->delete();
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('kyc.compensate_check_delete_failed', [
                    'check_id' => $check->id, 'error' => $e->getMessage(),
                ]);
            }
        }
        if ($snapshot !== null) {
            try {
                $organizer->forceFill($snapshot)->save();
            } catch (\Throwable $e) {
                \Illuminate\Support\Facades\Log::warning('kyc.compensate_restore_failed', [
                    'organizer_id' => $organizer->id, 'error' => $e->getMessage(),
                ]);
            }
        }
    }

    /** AML screening missing or older than the verification it gates. */
    private function amlStaleSince(Organizer $organizer, $verifiedAt): bool
    {
        if (in_array($organizer->aml_status ?? null, [null, '', 'not_screened'], true)
            || $organizer->aml_screened_at === null) {
            return true;
        }

        return $verifiedAt !== null
            && $organizer->aml_screened_at->lt(\Illuminate\Support\Carbon::parse($verifiedAt));
    }

    private function audit(string $action, Organizer $organizer, ?string $actorUserId, array $data): void
    {
        try {
            $this->auditLogService->log($action, 'organizer', $organizer->id, $data, $actorUserId);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('kyc.audit_failed', [
                'action' => $action, 'organizer_id' => $organizer->id, 'error' => $e->getMessage(),
            ]);
        }
    }
}

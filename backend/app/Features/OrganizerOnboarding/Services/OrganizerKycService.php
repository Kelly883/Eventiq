<?php

namespace App\Features\OrganizerOnboarding\Services;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck;
use App\Features\OrganizerOnboarding\Providers\HttpIdentityProvider;
use App\Features\OrganizerOnboarding\Providers\IdentityVerificationProvider;
use App\Features\OrganizerOnboarding\Providers\SandboxIdentityProvider;
use App\Models\Organizer;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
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
        $this->assertProviderUsable();
        if ($this->verification->tier($organizer) < 1) {
            throw ValidationException::withMessages([
                'identity' => ['Complete Tier 1 (phone + bank verification) before identity verification.'],
            ]);
        }
        $this->assertAttemptBudget($organizer, 'identity_'.$type);
        $hash = self::subjectHash($type, $number);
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

        $check = $this->record($organizer, 'identity_'.$type, $result, $number, $hash, [
            'legal_name_supplied' => true,
            'age_verified' => true, // controller enforces 18+
        ]);

        if ($result['status'] === 'passed') {
            $this->applyIdentityPass($organizer, $type, $number, $hash, $result, $actorUserId);
            $this->screenAml($organizer->fresh(), [$legalName], $actorUserId);
        } else {
            $organizer->forceFill([
                'kyc_status' => $result['status'] === 'manual_review' ? 'manual_review' : 'failed',
            ])->save();
            $this->audit('organizer.kyc_'.$result['status'], $organizer, $actorUserId, [
                'type' => $type, 'result_code' => $result['result_code'],
                'identity_last4' => substr(preg_replace('/\D/', '', $number) ?? '', -4),
            ]);
        }

        return ['check' => $check, 'status' => $result['status']];
    }

    /**
     * Tier 3: KYB — CAC registration + TIN + directors. Requires
     * Tier 2. Business/directors are AML-screened on pass.
     */
    public function verifyBusiness(Organizer $organizer, array $data, ?string $actorUserId = null): array
    {
        $this->assertProviderUsable();
        if ($this->verification->tier($organizer) < 2) {
            throw ValidationException::withMessages([
                'business' => ['Complete Tier 2 (BVN/NIN identity verification) before business verification.'],
            ]);
        }
        $this->assertAttemptBudget($organizer, 'business_kyb');
        $cacHash = self::subjectHash('cac', $data['cacNumber']);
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

        $check = $this->record($organizer, 'business_kyb', $result, $data['cacNumber'], $cacHash, [
            'business_name' => $data['businessName'],
            'business_type' => $data['businessType'] ?? null,
            'tin_last4' => substr(preg_replace('/\D/', '', $data['tin']) ?? '', -4),
            'tin_hash' => self::subjectHash('tin', $data['tin']),
            'directors' => array_values($data['directors'] ?? []),
            'registered_address_supplied' => ! empty($data['registeredAddress'] ?? null),
        ]);

        if ($result['status'] === 'passed') {
            $this->applyKybPass($organizer, $data, $cacHash, $result, $actorUserId);
            $this->screenAml($organizer->fresh(),
                array_merge([$data['businessName']], $data['directors'] ?? []), $actorUserId);
        } else {
            $organizer->forceFill([
                'kyb_status' => $result['status'] === 'manual_review' ? 'manual_review' : 'failed',
            ])->save();
            $this->audit('organizer.kyb_'.$result['status'], $organizer, $actorUserId, [
                'result_code' => $result['result_code'],
                'cac_last4' => substr(preg_replace('/\D/', '', $data['cacNumber']) ?? '', -4),
            ]);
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
        $organizer->forceFill([
            'aml_status' => $status,
            'aml_risk_level' => $result['risk_level'] ?? null,
            'aml_screened_at' => now(),
            'aml_expires_at' => $status === 'clear'
                ? now()->addMonths((int) config('organizer.kyc.aml_valid_months', 6)) : null,
        ])->save();
        $this->audit('organizer.aml_'.$status, $organizer, $actorUserId, [
            'result_code' => $result['result_code'],
            'risk_level' => $result['risk_level'] ?? null,
            'subjects_screened' => count($names),
        ]);

        return ['check' => $check, 'status' => $status];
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
            if ($locked->status !== 'manual_review') {
                throw ValidationException::withMessages([
                    'check' => ['Only checks awaiting manual review can be decided.'],
                ]);
            }
            $organizer = Organizer::whereKey($locked->organizer_id)->firstOrFail();
            $approved = $decision === 'approve';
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
            $this->verification->syncTier($organizer->fresh());
            $this->audit('organizer.verification_check_'.$decision, $organizer, $adminUserId, [
                'check_id' => $locked->id, 'type' => $locked->type, 'reason' => $reason,
            ]);

            return $locked->fresh();
        })();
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
        ])->save();
        $this->verification->syncTier($organizer->fresh());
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
        ])->save();
        $this->verification->syncTier($organizer->fresh());
        $this->audit('organizer.kyb_verified', $organizer, $actorUserId, [
            'business_name' => $data['businessName'],
            'cac_last4' => $organizer->cac_last4,
            'provider' => $this->provider()->name(),
        ]);
    }

    private function record(Organizer $organizer, string $type, array $result,
        ?string $number, ?string $hash, array $metadata): OrganizerVerificationCheck
    {
        if (! Schema::hasTable('organizer_verification_checks')) {
            abort(503, 'Verification is temporarily unavailable.');
        }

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
        if (! Schema::hasTable('organizer_verification_checks')) {
            return;
        }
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

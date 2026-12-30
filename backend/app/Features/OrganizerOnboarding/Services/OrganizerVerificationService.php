<?php

namespace App\Features\OrganizerOnboarding\Services;

use App\Features\Compliance\Services\AuditLogService;
use App\Features\Payouts\Services\SettlementService;
use App\Models\Organizer;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Organizer verification tiers.
 *
 * Tier 0 (unverified): first publish needs admin approval, cumulative
 * gross sales capped at config('organizer.unverified_sales_cap_minor'),
 * no settlement generation or payout dispatch.
 * Verified: both factors complete — (1) phone OTP, (2) bank account
 * holder name resolved via Paystack/Flutterwave matching the name the
 * organizer supplied. Completing the second factor flips the tier;
 * either order works. fraud_hold blocks payouts independently of tier.
 *
 * Tier 2 adds BVN/NIN identity verification and Tier 3 KYB
 * (CAC + TIN) via OrganizerKycService; raw numbers are never stored
 * (last4 + HMAC hash only). AML hit/review blocks payouts at any tier.
 * The organizers row stores only masked bank details; a full account
 * number lives only as an encrypted organizer_payout_methods row.
 */
class OrganizerVerificationService
{
    public const METHOD = 'phone_otp+bank_name_match';

    public function __construct(private AuditLogService $auditLogService)
    {
    }

    public function isVerified(Organizer $organizer): bool
    {
        return $organizer->verificationStatus === 'verified';
    }

    public function phoneVerified(Organizer $organizer): bool
    {
        return $organizer->phone_verified_at !== null;
    }

    public function bankVerified(Organizer $organizer): bool
    {
        return $organizer->bank_verified_at !== null;
    }

    public function identityVerified(Organizer $organizer): bool
    {
        return ($organizer->kyc_status ?? null) === 'verified'
            && $organizer->identity_verified_at !== null
            && ($organizer->identity_expires_at === null || $organizer->identity_expires_at->isFuture());
    }

    public function kybVerified(Organizer $organizer): bool
    {
        return ($organizer->kyb_status ?? null) === 'verified'
            && $organizer->kyb_verified_at !== null
            && ($organizer->kyb_expires_at === null || $organizer->kyb_expires_at->isFuture());
    }

    public function amlClear(Organizer $organizer): bool
    {
        return ($organizer->aml_status ?? null) === 'clear'
            && ($organizer->aml_expires_at === null || $organizer->aml_expires_at->isFuture());
    }

    /**
     * Derived tier — factors are the source of truth, the
     * verification_tier column is a synced cache for listing/filtering.
     * Losing phone/bank drops straight to 0; expired identity/KYB
     * drops to the tier below until re-verified.
     */
    public function tier(Organizer $organizer): int
    {
        // Verified status is the Tier 1 baseline: it is only set when
        // phone+bank complete, and every revocation path (phone change,
        // bank deletion, admin revoke) resets it to unverified. Legacy
        // verified rows without factor timestamps keep Tier 1.
        if (! $this->isVerified($organizer)) {
            return 0;
        }
        if (! $this->identityVerified($organizer)) {
            return 1;
        }

        return $this->kybVerified($organizer) ? 3 : 2;
    }

    /**
     * Persist the derived tier cache. verification_tier is
     * migration-guaranteed (2026_12_28_000005): no Schema probe
     * in submit paths (Neon pooler 25P02 class). Self-healing:
     * callers may invoke this on an already-consistent organizer
     * to repair a cache left stale by a mid-sequence failure.
     */
    public function syncTier(Organizer $organizer): int
    {
        $tier = $this->tier($organizer);
        // Compare against the DB value, not the in-memory
        // attribute: a stale instance must not skip repairing a
        // cache another write left behind.
        $current = $organizer->exists
            ? Organizer::query()->whereKey($organizer->id)->value('verification_tier')
            : $organizer->verification_tier;
        if ((int) ($current ?? 0) !== $tier) {
            Organizer::query()->whereKey($organizer->id)
                ->update(['verification_tier' => $tier]);
            $organizer->forceFill(['verification_tier' => $tier]);
            $organizer->syncOriginalAttribute('verification_tier');
        }

        return $tier;
    }

    /** Audit writes never fail a completed verification. */
    private function auditBestEffort(string $action, Organizer $organizer, array $data, ?string $actorUserId): void
    {
        try {
            $this->auditLogService->log($action, 'organizer', $organizer->id, $data, $actorUserId);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('organizer.verification.audit_failed', [
                'action' => $action, 'organizer_id' => $organizer->id, 'error' => $e->getMessage(),
            ]);
        }
    }

    /** Single-payout ceiling for a tier in minor units; null = unlimited. */
    public function payoutLimitMinor(int $tier): ?int
    {
        $limits = (array) config('organizer.tier_payout_limit_minor', []);
        $limit = $limits[$tier] ?? null;

        return $limit === null ? null : (int) $limit;
    }

    /** Lowest tier whose limit covers $amountMinor (3 when unlimited needed). */
    public function requiredTierForAmount(int $amountMinor): int
    {
        foreach ([1, 2, 3] as $tier) {
            $limit = $this->payoutLimitMinor($tier);
            if ($limit === null || $amountMinor <= $limit) {
                return $tier;
            }
        }

        return 3;
    }

    /**
     * Central payout eligibility (phase E) — the ONE definition used by
     * settlement generation, manual settlement, organizer retry and
     * transfer dispatch. $amountMinor null = amount not yet known
     * (generation): tier/AML/fraud gates apply, limit check deferred
     * to dispatch where the amount is known.
     *
     * @return array{eligible:bool,reasons:string[],tier:int,requiredTier:?int,payoutLimitMinor:?int}
     */
    public function payoutEligibility(Organizer $organizer, ?int $amountMinor = null): array
    {
        $tier = $this->tier($organizer);
        $reasons = [];
        if ($organizer->fraud_hold) {
            $reasons[] = 'organizer_fraud_hold';
        }
        $aml = (string) ($organizer->aml_status ?? 'not_screened');
        if ($aml === 'hit') {
            $reasons[] = 'aml_hit';
        } elseif ($aml === 'review') {
            $reasons[] = 'aml_review_pending';
        }
        if ($tier === 0) {
            $reasons[] = 'organizer_unverified';
        }
        // Tier 2+ money requires a current AML clearance; Tier 1 keeps
        // working unscreened (existing organizers) unless hit/review.
        if ($tier >= 2 && ! $this->amlClear($organizer) && $aml !== 'hit' && $aml !== 'review') {
            $reasons[] = 'aml_screening_required';
        }
        $requiredTier = $amountMinor === null ? null : $this->requiredTierForAmount($amountMinor);
        if ($requiredTier !== null && $tier < $requiredTier) {
            $reasons[] = 'payout_limit_exceeded_for_tier';
        }

        return [
            'eligible' => $reasons === [],
            'reasons' => $reasons,
            'tier' => $tier,
            'requiredTier' => $requiredTier,
            'payoutLimitMinor' => $this->payoutLimitMinor($tier),
        ];
    }

    /** First blocking reason, or null when eligible. See payoutEligibility. */
    public function payoutBlockReason(Organizer $organizer, ?int $amountMinor = null): ?string
    {
        return $this->payoutEligibility($organizer, $amountMinor)['reasons'][0] ?? null;
    }

    /** API payload for GET /api/organizers/me/verification. */
    public function statusPayload(Organizer $organizer): array
    {
        $verified = $this->isVerified($organizer);
        $tier = $this->tier($organizer);
        $eligibility = $this->payoutEligibility($organizer);
        $reasons = [];
        if (! $this->phoneVerified($organizer)) {
            $reasons[] = 'phone_not_verified';
        }
        if (! $this->bankVerified($organizer)) {
            $reasons[] = 'bank_not_verified';
        }
        if ($tier === 1) {
            $reasons[] = 'identity_not_verified';
        }
        if ($tier === 2) {
            $reasons[] = 'kyb_not_verified';
        }
        if (($organizer->aml_status ?? null) === 'review') {
            $reasons[] = 'aml_review_pending';
        }
        if (($organizer->aml_status ?? null) === 'hit') {
            $reasons[] = 'aml_hit';
        }
        if ($organizer->fraud_hold) {
            $reasons[] = 'fraud_hold';
        }

        return [
            'verificationStatus' => $verified ? 'verified' : 'unverified',
            'tier' => $tier,
            'tierLabel' => ['Tier 0 — Unverified', 'Tier 1 — Phone + bank verified',
                'Tier 2 — Identity verified (BVN/NIN)', 'Tier 3 — Business verified (KYB)'][$tier],
            'phoneVerified' => $this->phoneVerified($organizer),
            'bankVerified' => $this->bankVerified($organizer),
            'identityVerified' => $this->identityVerified($organizer),
            'identityType' => $organizer->identity_type ?? null,
            'identityLast4' => $organizer->identity_last4 ?? null,
            'kycStatus' => $organizer->kyc_status ?? 'not_started',
            'kybVerified' => $this->kybVerified($organizer),
            'kybStatus' => $organizer->kyb_status ?? 'not_started',
            'businessName' => $organizer->business_name ?? null,
            'amlStatus' => $organizer->aml_status ?? 'not_screened',
            'amlScreenedAt' => $organizer->aml_screened_at?->toISO8601String(),
            'verifiedAt' => $organizer->verified_at?->toISO8601String(),
            // Cap applies only at Tier 0; null from Tier 1 up.
            'salesCapMinor' => $tier === 0 ? $this->salesCapMinor() : null,
            'payoutLimitMinor' => $this->payoutLimitMinor($tier),
            'currency' => config('organizer.currency', 'NGN'),
            'payoutEligible' => $eligibility['eligible'],
            'payoutBlockReasons' => $eligibility['reasons'],
            'reasons' => $reasons,
            'nextStep' => match ($tier) {
                0 => 'Verify phone + bank account to reach Tier 1 and unlock payouts.',
                1 => 'Verify BVN or NIN to reach Tier 2 and raise your payout limit.',
                2 => 'Complete business verification (CAC + TIN) to reach Tier 3.',
                default => null,
            },
        ];
    }

    public function salesCapMinor(): int
    {
        return (int) config('organizer.unverified_sales_cap_minor', 50000000);
    }

    /**
     * Flip to verified when both factors are complete. Called after
     * each factor lands; a no-op until the second one does, and a
     * no-op when already verified (verified_at/method are preserved).
     */
    public function completeVerificationIfEligible(Organizer $organizer, ?string $actorUserId = null): bool
    {
        if ($this->isVerified($organizer)) {
            // Self-heal a tier cache left stale when an earlier
            // attempt died after the verified save.
            $this->syncTier($organizer);

            return false;
        }
        if (! $this->phoneVerified($organizer) || ! $this->bankVerified($organizer)) {
            return false;
        }

        // verification_tier rides the same single UPDATE, so a
        // failure cannot leave verified status with a stale tier.
        $organizer->forceFill([
            'verificationStatus' => 'verified',
            'verified_at' => now(),
            'verification_method' => self::METHOD,
        ]);
        $organizer->forceFill(['verification_tier' => $this->tier($organizer)])->save();

        $this->auditBestEffort('organizer.verified', $organizer, [
            'verification_method' => self::METHOD,
            'bank_verification_gateway' => $organizer->bank_verification_gateway,
            'bank_account_last4' => $organizer->bank_account_last4,
        ], $actorUserId);

        return true;
    }

    /**
     * Tier 0 first-publish gate: an unverified organizer whose first
     * publish has not been admin-approved (and who has no event that
     * already reached published, e.g. legacy rows) publishes into
     * pending_review instead of published.
     */
    public function requiresFirstPublishReview(Organizer $organizer): bool
    {
        if ($this->isVerified($organizer)) {
            return false;
        }
        if ($organizer->first_publish_approved_at !== null) {
            return false;
        }

        return ! $organizer->events()
            ->whereIn('status', ['published', 'flagged', 'archived'])
            ->exists();
    }

    /**
     * Cumulative gross sales in minor units across the organizer's
     * events: paid orders (SettlementService::PAID_ORDER_STATUSES)
     * plus pending orders. Pending counts because the order holds
     * inventory and may still pay; abandoned pendings expire via
     * ExpirePendingOrders (config app.pending_order_expiration_hours),
     * after which they stop counting. Refunded/chargeback orders stay
     * in gross (same definition as settlement gross): the cap is on
     * sales volume through an unverified account, not net retained.
     */
    public function grossSalesMinor(Organizer $organizer): int
    {
        if (! Schema::hasTable('orders') || ! Schema::hasTable('events')) {
            return 0;
        }

        $grossMajor = DB::table('orders')
            ->join('events', 'events.id', '=', 'orders.event_id')
            ->where('events.organizer_id', $organizer->id)
            ->whereIn('orders.status', [...SettlementService::PAID_ORDER_STATUSES, 'pending'])
            ->whereNull('orders.deleted_at')
            ->sum('orders.total_amount');

        return (int) round(((float) $grossMajor) * 100);
    }

    /**
     * Whether a new order of $orderMinor would breach the Tier 0 cap.
     * Callers enforcing this at checkout must hold a row lock on the
     * organizer inside the order-creation transaction so concurrent
     * checkouts for the same organizer serialize on the check; see
     * CheckoutController. Verified organizers are never capped.
     */
    public function wouldExceedSalesCap(Organizer $organizer, int $orderMinor): bool
    {
        if ($this->isVerified($organizer)) {
            return false;
        }

        return $this->grossSalesMinor($organizer) + $orderMinor > $this->salesCapMinor();
    }

    /**
     * Bank holder name match rule.
     *
     * Both names are normalized (lowercase, punctuation stripped,
     * whitespace collapsed) and compared as token sets, so case,
     * punctuation and word order do not matter ("BELLO, Ade" matches
     * "Ade Bello"). A match requires every token of the shorter name
     * to match a distinct token of the longer name, where a
     * single-letter token (an initial) matches a token starting with
     * that letter. The shorter name must carry at least two tokens
     * unless both names are a single identical token — one shared
     * surname alone never verifies an account.
     *
     * Initials alone never verify: at least one token pair must be
     * an exact full-token match of 3+ characters (e.g. the surname
     * in "A. Bello"), so a supplied "A B" cannot verify against
     * "Adewale Bello". The one exception is two identical token
     * sets ("Jo Li" == "Jo Li"), where every token matched exactly
     * even though each is short.
     */
    public function namesMatch(string $supplied, string $resolved): bool
    {
        $a = $this->nameTokens($supplied);
        $b = $this->nameTokens($resolved);
        if ($a === [] || $b === []) {
            return false;
        }
        if (count($a) > count($b)) {
            [$a, $b] = [$b, $a]; // $a is the shorter token list
        }
        if (count($a) < 2) {
            return $a === $b;
        }

        // Exact tokens first, so an initial cannot consume the
        // candidate an exact token needs; initials match what remains.
        $remaining = $b;
        $unmatched = [];
        $hasFullExactMatch = false;
        foreach ($a as $token) {
            $matched = null;
            foreach ($remaining as $i => $candidate) {
                if ($candidate === $token) {
                    $matched = $i;
                    break;
                }
            }
            if ($matched === null) {
                $unmatched[] = $token;
                continue;
            }
            if (mb_strlen($token) >= 3) {
                $hasFullExactMatch = true;
            }
            unset($remaining[$matched]);
        }
        foreach ($unmatched as $token) {
            $matched = null;
            foreach ($remaining as $i => $candidate) {
                if ((mb_strlen($token) === 1 && str_starts_with($candidate, $token))
                    || (mb_strlen($candidate) === 1 && str_starts_with($token, $candidate))) {
                    $matched = $i;
                    break;
                }
            }
            if ($matched === null) {
                return false;
            }
            unset($remaining[$matched]);
        }

        if ($hasFullExactMatch) {
            return true;
        }

        // No full token: only an identical token set (every token
        // matched exactly, e.g. genuinely short names) verifies.
        $sortedA = $a;
        $sortedB = $b;
        sort($sortedA);
        sort($sortedB);

        return $unmatched === [] && $sortedA === $sortedB;
    }

    /**
     * Revoke the bank factor when no verified payout method remains
     * (e.g. the verified destination was deleted). Clears
     * bank_verified_at and the masked bank details and downgrades
     * the verified tier; the phone factor is retained, so
     * re-verifying a bank account restores the tier. When another
     * verified method remains, the factor is retained and the
     * masked details are repointed at that method. Returns true
     * when the factor was revoked.
     */
    public function revokeBankFactorIfNoVerifiedMethod(Organizer $organizer, ?string $actorUserId = null): bool
    {
        if ($organizer->bank_verified_at === null) {
            return false;
        }

        $remainingVerified = $organizer->payoutMethods()
            ->where('verification_status', 'verified')
            ->orderByDesc('is_default')
            ->first();
        if ($remainingVerified) {
            if ($organizer->bank_account_last4 !== $remainingVerified->last4()
                || $organizer->bank_code !== $remainingVerified->bank_code) {
                $organizer->forceFill([
                    'bank_code' => $remainingVerified->bank_code,
                    'bank_account_last4' => $remainingVerified->last4(),
                    'bank_account_name' => $remainingVerified->account_name,
                    // Which gateway verified this method is not
                    // recorded on the method; do not claim the old one.
                    'bank_verification_gateway' => null,
                ])->save();
            }

            return false;
        }

        $wasVerified = $this->isVerified($organizer);
        $organizer->forceFill([
            'bank_verified_at' => null,
            'bank_verification_gateway' => null,
            'bank_code' => null,
            'bank_account_last4' => null,
            'bank_account_name' => null,
        ] + ($wasVerified ? [
            'verificationStatus' => 'unverified',
            'verified_at' => null,
            'verification_method' => null,
        ] : []));
        // Tier cache in the same UPDATE (see completeVerification).
        $organizer->forceFill(['verification_tier' => $this->tier($organizer)])->save();

        $this->auditBestEffort('organizer.bank_factor_revoked', $organizer, [
            'reason' => 'no_verified_payout_method_remaining',
            'tier_downgraded' => $wasVerified,
        ], $actorUserId);

        return true;
    }

    /** @return string[] */
    private function nameTokens(string $name): array
    {
        $normalized = preg_replace('/[^\p{L}\p{N}\s]/u', ' ', mb_strtolower(trim($name)));

        return array_values(array_filter(preg_split('/\s+/u', (string) $normalized) ?: []));
    }

    /**
     * Normalize a Nigerian/international phone to E.164-ish form:
     * 0803… / 234803… / +234 803… all become +234803…. Returns null
     * when the result is not a plausible international number.
     */
    public function normalizePhone(string $phone): ?string
    {
        $digits = preg_replace('/[^\d+]/', '', trim($phone)) ?? '';
        if (str_starts_with($digits, '00')) {
            $digits = '+'.substr($digits, 2);
        } elseif (str_starts_with($digits, '0')) {
            $digits = '+234'.substr($digits, 1);
        } elseif (! str_starts_with($digits, '+')) {
            $digits = '+'.$digits;
        }

        return preg_match('/^\+[1-9]\d{7,14}$/', $digits) ? $digits : null;
    }
}

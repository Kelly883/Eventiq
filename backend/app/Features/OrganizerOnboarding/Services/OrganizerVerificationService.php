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
 * No BVN/NIN is collected. The organizers row stores only masked bank
 * details (last4 + bank code + resolved name); a full account number
 * is stored only as an encrypted organizer_payout_methods destination.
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

    /**
     * Why payouts are blocked for this organizer, or null when eligible.
     * Single definition used by settlement generation, manual settlement
     * creation and payout dispatch so the gates cannot drift.
     */
    public function payoutBlockReason(Organizer $organizer): ?string
    {
        if ($organizer->fraud_hold) {
            return 'organizer_fraud_hold';
        }
        if (! $this->isVerified($organizer)) {
            return 'organizer_unverified';
        }

        return null;
    }

    /** API payload for GET /api/organizers/me/verification. */
    public function statusPayload(Organizer $organizer): array
    {
        $verified = $this->isVerified($organizer);
        $reasons = [];
        if (! $this->phoneVerified($organizer)) {
            $reasons[] = 'phone_not_verified';
        }
        if (! $this->bankVerified($organizer)) {
            $reasons[] = 'bank_not_verified';
        }
        if ($organizer->fraud_hold) {
            $reasons[] = 'fraud_hold';
        }

        return [
            'verificationStatus' => $verified ? 'verified' : 'unverified',
            'phoneVerified' => $this->phoneVerified($organizer),
            'bankVerified' => $this->bankVerified($organizer),
            'verifiedAt' => $organizer->verified_at?->toISO8601String(),
            // Cap applies only while unverified; null once verified.
            'salesCapMinor' => $verified ? null : $this->salesCapMinor(),
            'currency' => config('organizer.currency', 'NGN'),
            'payoutEligible' => $this->payoutBlockReason($organizer) === null,
            'reasons' => $reasons,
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
        if ($this->isVerified($organizer)
            || ! $this->phoneVerified($organizer)
            || ! $this->bankVerified($organizer)) {
            return false;
        }

        $organizer->forceFill([
            'verificationStatus' => 'verified',
            'verified_at' => now(),
            'verification_method' => self::METHOD,
        ])->save();

        $this->auditLogService->log('organizer.verified', 'organizer', $organizer->id, [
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
        ] : []))->save();

        $this->auditLogService->log('organizer.bank_factor_revoked', 'organizer', $organizer->id, [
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

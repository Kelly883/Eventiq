# Organizer KYC/KYB tiers and limits

| Tier | Requirements | Sell | First publish | Single-payout limit |
|---|---|---|---|---|
| 0 | Account only | Gross cap ₦500,000 (config) | Admin review | None (no payouts) |
| 1 | Phone OTP + bank account name-match (Paystack/Flutterwave resolve) | No sales cap | No review | ₦1,000,000 |
| 2 | Tier 1 + BVN **or** NIN via licensed provider + AML clear | No sales cap | No review | ₦10,000,000 |
| 3 | Tier 2 + KYB: CAC registration + TIN + directors screened | No sales cap | No review | No platform limit |

- Limits are config (`ORGANIZER_TIER1/2_PAYOUT_LIMIT_MINOR`, kobo).
- Central gate: `OrganizerVerificationService::payoutEligibility($org, $amountMinor)`
  is the single definition used by settlement generation, manual
  settlement, payout retry and transfer dispatch. Amount-aware at
  dispatch; generation applies tier/AML/fraud gates.
- fraud_hold and AML hit/review block payouts at every tier. The
  superadmin fraud override does **not** bypass tier/AML/limit gates.
- Existing Tier 1 organizers keep Tier 1 (no grandfathering to 2/3,
  no retroactive AML requirement until they upgrade or are rescreened).
- Losing phone/bank drops to Tier 0; expired identity/KYB drops one
  tier until re-verified (identity/KYB 12 months, AML 6 months).
- Tier is derived from factors; `verification_tier` column is a cache.

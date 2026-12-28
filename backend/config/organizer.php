<?php

return [
    /*
    |--------------------------------------------------------------------------
    | Organizer verification tiers (KYC/KYB phases A-G)
    |--------------------------------------------------------------------------
    |
    | Tier 0: account only. First publish needs admin approval, cumulative
    |   gross sales capped, NO payouts.
    | Tier 1: phone OTP + bank account name-match. Payouts up to the
    |   tier-1 single-payout limit.
    | Tier 2: Tier 1 + BVN/NIN identity check via a licensed provider
    |   (raw number never stored) + AML screening clear. Higher limit.
    | Tier 3: Tier 2 + KYB (CAC registration + TIN + directors screened).
    |   No platform payout limit (gateway/bank limits still apply).
    |
    | fraud_hold and an AML hit/review block payouts at every tier.
    | Existing Tier 1 organizers are NOT grandfathered into Tier 2/3.
    |
    */

    // Cumulative gross sales ceiling for Tier 0, minor units (kobo).
    // Default ₦500,000. Gross = paid + pending orders (see service).
    'unverified_sales_cap_minor' => (int) env('ORGANIZER_UNVERIFIED_SALES_CAP_MINOR', 50000000),

    'currency' => env('ORGANIZER_VERIFICATION_CURRENCY', 'NGN'),

    // Single-payout ceiling per tier, minor units; null = unlimited.
    'tier_payout_limit_minor' => [
        0 => 0,
        1 => (int) env('ORGANIZER_TIER1_PAYOUT_LIMIT_MINOR', 100000000),   // ₦1,000,000
        2 => (int) env('ORGANIZER_TIER2_PAYOUT_LIMIT_MINOR', 1000000000),  // ₦10,000,000
        3 => null,
    ],

    'kyc' => [
        // sandbox | http. Sandbox is deterministic test behaviour and is
        // refused in production unless explicitly allowed (staging only).
        'provider' => env('KYC_PROVIDER', 'sandbox'),
        'provider_name' => env('KYC_PROVIDER_NAME', 'http'),
        'provider_base_url' => env('KYC_PROVIDER_BASE_URL'),
        'provider_api_key' => env('KYC_PROVIDER_API_KEY'),
        'identity_path' => env('KYC_IDENTITY_PATH', '/identity/verify'),
        'business_path' => env('KYC_BUSINESS_PATH', '/business/verify'),
        'aml_path' => env('KYC_AML_PATH', '/aml/screen'),
        'provider_timeout_seconds' => (int) env('KYC_PROVIDER_TIMEOUT_SECONDS', 15),
        'allow_sandbox_in_production' => filter_var(
            env('KYC_ALLOW_SANDBOX_IN_PRODUCTION', false), FILTER_VALIDATE_BOOLEAN
        ),
        // Failed/manual attempts per check type per rolling 24h.
        'max_attempts_per_day' => (int) env('KYC_MAX_ATTEMPTS_PER_DAY', 5),
        // Re-verification cadence.
        'identity_valid_months' => (int) env('KYC_IDENTITY_VALID_MONTHS', 12),
        'kyb_valid_months' => (int) env('KYC_KYB_VALID_MONTHS', 12),
        'aml_valid_months' => (int) env('KYC_AML_VALID_MONTHS', 6),
        // Sandbox AML blocklist (comma-separated exact names). Real
        // screening is the provider's sanctions/PEP/adverse-media data.
        'aml_blocklist' => array_values(array_filter(array_map(
            'trim', explode(',', (string) env('KYC_AML_BLOCKLIST', ''))
        ))),
    ],
];

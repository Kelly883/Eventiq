<?php

return [
    /*
    |--------------------------------------------------------------------------
    | Settlement engine
    |--------------------------------------------------------------------------
    | Periods are calendar-aligned per policy frequency (daily / weekly
    | Mon-Sun / biweekly / monthly). An order becomes eligible once its
    | payment date + policy payout_hold_days has passed, so the engine
    | settles the most recent completed period whose end + hold days
    | is in the past. Amounts below the policy minimum threshold are
    | skipped (not created) and roll into the next period naturally
    | because eligibility is date-based, not consumption-based... see
    | SettlementService for the exact earnings definition and the
    | already-settled exclusion that prevents double payment.
    */
    'default_currency' => env('PAYOUTS_DEFAULT_CURRENCY', 'NGN'),
    'default_gateway' => env('PAYOUTS_DEFAULT_GATEWAY', 'paystack'),
    'stale_processing_minutes' => (int) env('PAYOUTS_STALE_PROCESSING_MINUTES', 60),

    // Auto-dispatch approved settlements to the transfer job on the
    // scheduler. Off by default: approval then process stays a manual
    // two-step until the owner enables it.
    'auto_dispatch' => (bool) env('PAYOUTS_AUTO_DISPATCH', false),

    // Bank destination change cooling-off: payouts to a changed bank
    // account are blocked for this many hours after the change.
    'bank_change_cooling_off_hours' => (int) env('PAYOUTS_BANK_COOLING_OFF_HOURS', 48),

    // Require gateway-verified bank accounts before processing.
    // Enable after existing methods have been verified (organizer
    // payout-methods verify endpoint); legacy unverified methods are
    // blocked while this is on. Default stays false (flipping it is
    // an ops decision), but adding a method already fails closed
    // for verified-tier organizers when gateway resolution cannot
    // verify the account, so a payout-eligible organizer cannot
    // silently point payouts at an unverified destination.
    'require_verified_bank_account' => (bool) env('PAYOUTS_REQUIRE_VERIFIED_BANK_ACCOUNT', false),
];

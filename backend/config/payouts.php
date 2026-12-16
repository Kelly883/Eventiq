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
];

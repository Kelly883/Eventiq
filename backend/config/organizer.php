<?php

return [
    /*
    |--------------------------------------------------------------------------
    | Organizer onboarding / verification tiers
    |--------------------------------------------------------------------------
    |
    | Tier 0 (unverified): an organizer who has not completed phone OTP +
    | bank account name-match verification. Tier 0 organizers may create
    | events, but their first publish needs admin approval, cumulative
    | gross sales are capped, and no payout/settlement is generated or
    | dispatched. Completing both verification factors lifts all three
    | gates (fraud_hold still blocks payouts independently).
    |
    */

    // Cumulative gross sales ceiling for unverified organizers, in minor
    // units (kobo). Default ₦500,000. Gross = paid orders
    // (completed/partially_refunded/refunded/chargeback) plus pending
    // orders (which expire after config('app.pending_order_expiration_hours'))
    // across all of the organizer's events, in NGN.
    'unverified_sales_cap_minor' => (int) env('ORGANIZER_UNVERIFIED_SALES_CAP_MINOR', 50000000),

    'currency' => env('ORGANIZER_VERIFICATION_CURRENCY', 'NGN'),
];

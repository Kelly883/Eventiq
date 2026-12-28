<?php
return [
    // When true, admins without confirmed TOTP are flagged
    // two_factor_setup_required at login (frontend forces setup).
    // Enable only after admins have enrolled to avoid lockout.
    'require_admin_2fa' => (bool) env('REQUIRE_ADMIN_2FA', false),
];

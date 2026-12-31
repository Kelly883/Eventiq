<?php
return [
    // When true, admins without confirmed TOTP are flagged
    // two_factor_setup_required at login AND blocked by
    // BearerTokenAuth on every route except api/auth/me,
    // api/auth/logout and the api/auth/2fa status/setup/confirm
    // flow. Canonical key; config/setup.php carries the same env
    // var as a legacy alias (readers OR both via
    // BearerTokenAuth::requireAdminTwoFactor()).
    // Enable only after admins have enrolled to avoid lockout.
    'require_admin_2fa' => (bool) env('REQUIRE_ADMIN_2FA', false),
];

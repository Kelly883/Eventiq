<?php

return [
    // Enable the one‑time bootstrap route that lets an authenticated user create the
    // very first admin when no admin exists. Set to false in production after the first
    // admin has been created.
    'allow_first_admin' => env('ALLOW_FIRST_ADMIN', false),

    // Maximum number of admin/superadmin accounts the public
    // POST /api/auth/admin-setup bootstrap may create. Once this many
    // privileged accounts exist (any admin/superadmin spelling, via
    // the role column, role_id, or the role_user pivot) the endpoint
    // returns 404. Additional admins are added by an existing admin.
    'admin_limit' => env('ADMIN_LIMIT', 1),

    // Shared secret gating POST /api/auth/admin-setup in every
    // environment (audit 2026-12-30 #19). Callers must present it
    // via the X-Admin-Setup-Token header or a setup_token body
    // field. Set it before first bootstrap; remove/rotate it once
    // the first admin exists. Empty = bootstrap disabled
    // (fail closed; use the admin:create CLI instead).
    'setup_token' => env('ADMIN_SETUP_TOKEN'),

    // When true, admins are expected to enrol in TOTP two-factor
    // (exposed via GET /api/auth/2fa/status and the login response).
    // Enrolled admins are always challenged at login; unenrolled
    // admins are NOT locked out by this flag alone, so enabling it
    // cannot brick the only admin account before enrolment.
    // Legacy alias of config/security.php require_admin_2fa (same
    // env var). Readers must use
    // BearerTokenAuth::requireAdminTwoFactor(), which ORs both keys
    // so they can never disagree into a fail-open.
    'require_admin_2fa' => (bool) env('REQUIRE_ADMIN_2FA', false),
];

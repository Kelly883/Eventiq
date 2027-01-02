<?php

return [

    /*
    |--------------------------------------------------------------------------
    | Cross-Origin Resource Sharing (CORS) Configuration
    |--------------------------------------------------------------------------
    |
    | Applies to API routes and Sanctum's stateful CSRF cookie route so the
    | Vite-served React frontend (localhost:3000 in dev) can call this API.
    |
    */

    'paths' => ['api/*', 'sanctum/csrf-cookie'],

    'allowed_methods' => ['*'],

    // Comma-separated list in CORS_ALLOWED_ORIGINS, e.g.
    // "http://localhost:3000,https://app.eventiq.example"
    // PRD 274: env-driven explicit origins only. '*' is stripped
    // unconditionally — with supports_credentials=true a wildcard
    // would let any site make credentialed calls (and browsers
    // reject the combination anyway, breaking the real frontend).
    // Production values remain an owner/deploy setting.
    'allowed_origins' => array_values(array_filter(
        array_map('trim', explode(',', (string) env('CORS_ALLOWED_ORIGINS', 'http://localhost:3000'))),
        fn ($origin) => $origin !== '' && $origin !== '*'
    )),

    'allowed_origins_patterns' => [],

    'allowed_headers' => ['*'],

    'exposed_headers' => ['Retry-After', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset'],

    'max_age' => 0,

    // true only if the frontend sends cookies/Authorization headers (Sanctum SPA auth).
    'supports_credentials' => true,

];

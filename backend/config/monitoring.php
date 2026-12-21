<?php

return [
    /*
    |--------------------------------------------------------------------------
    | Error monitoring (PRD 302/309)
    |--------------------------------------------------------------------------
    |
    | Env-gated and optional-dependency: with no SENTRY_DSN nothing is
    | reported anywhere (App\Support\Monitoring is a no-op). To enable,
    | the owner installs sentry/sentry-laravel and sets SENTRY_DSN (and
    | VITE_SENTRY_DSN + @sentry/react on the frontend). No DSN is ever
    | hardcoded and no error is claimed logged while disabled.
    |
    */

    'sentry_dsn' => env('SENTRY_DSN'),

    'environment' => env('SENTRY_ENVIRONMENT', env('APP_ENV', 'production')),

    // Errors only by default; raise deliberately if tracing is wanted.
    'traces_sample_rate' => (float) env('SENTRY_TRACES_SAMPLE_RATE', 0),
];

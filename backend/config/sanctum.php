<?php

use Laravel\Sanctum\Sanctum;

return [

    /*
    |--------------------------------------------------------------------------
    | Stateful Domains
    |--------------------------------------------------------------------------
    |
    | Requests from the following domains / hosts will receive stateful API
    | authentication cookies. These are typically the frontend origins used by
    | local development and production SPAs.
    |
    */

    'stateful' => explode(',', env('SANCTUM_STATEFUL_DOMAINS', sprintf(
        '%s%s',
        'localhost,localhost:3000,localhost:5173,127.0.0.1,127.0.0.1:8000,::1',
        Sanctum::currentApplicationUrlWithPort()
    ))),

    /*
    |--------------------------------------------------------------------------
    | Sanctum Guards
    |--------------------------------------------------------------------------
    */

    // PAT-only: the web/session guard is deliberately NOT consulted.
    // Nothing in this app logs a user into the web guard (login issues
    // a custom bearer Session token), so a session cookie — forged or
    // otherwise — must never authenticate an API request. With
    // ['web'] here, a forged unsigned cookie-driver session payload
    // naming any user id was a full auth bypass (pentest 2026-12-29).
    'guard' => [],

    /*
    |--------------------------------------------------------------------------
    | Expiration Minutes
    |--------------------------------------------------------------------------
    */

    // Lifetimes are clamped to sane minimums (2026-12-30): a 0 /
    // negative / non-numeric env value must never disable expiry or
    // the idle timeout (idle 0 previously meant "never idle-expire"
    // in Session::isIdleExpired()). Minimums: absolute lifetime
    // 60 minutes, idle timeout 5 minutes; remember-me values are
    // additionally at least the non-remember values.
    'expiration' => max(60, (int) env('SANCTUM_TOKEN_EXPIRATION', 10080)),
    // Idle timeout: minutes of inactivity before a session is invalidated.
    // Works alongside the absolute expiration. Default 30 minutes.
    'idle_timeout' => max(5, (int) env('SESSION_IDLE_TIMEOUT_MINUTES', 30)),
    // Remember-me sessions (login with remember_me=true, token kept in
    // localStorage): longer absolute lifetime and idle window so a browser
    // restart next day stays logged in. Defaults: 30 days / 7 days.
    'remember_expiration' => max(60, (int) env('SANCTUM_TOKEN_EXPIRATION', 10080), (int) env('SESSION_REMEMBER_EXPIRATION_MINUTES', 43200)),
    'remember_idle_timeout' => max(5, (int) env('SESSION_IDLE_TIMEOUT_MINUTES', 30), (int) env('SESSION_REMEMBER_IDLE_TIMEOUT_MINUTES', 10080)),

    /*
    |--------------------------------------------------------------------------
    | Token Prefix
    |--------------------------------------------------------------------------
    */

    'token_prefix' => env('SANCTUM_TOKEN_PREFIX', ''),

    /*
    |--------------------------------------------------------------------------
    | Sanctum Middleware
    |--------------------------------------------------------------------------
    */

    'middleware' => [
        'authenticate_session' => Laravel\Sanctum\Http\Middleware\AuthenticateSession::class,
        'encrypt_cookies' => Illuminate\Cookie\Middleware\EncryptCookies::class,
        'validate_csrf_token' => Illuminate\Foundation\Http\Middleware\ValidateCsrfToken::class,
    ],
];

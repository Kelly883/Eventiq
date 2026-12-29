<?php

use Illuminate\Support\Str;

return [

    /*
    |----------------------------------------------------------------------
    | Default: cookie driver
    |----------------------------------------------------------------------
    | The 'database' driver CANNOT be used with this app: the `sessions`
    | table is the custom bearer-token store (app/Models/Session.php),
    | whose schema (token, expiresAt, revokedAt) has no `payload` column.
    | With the database driver every request 500s on session write.
    | Production uses signed stateless cookies (see .env.example) — this
    | default keeps any environment without an explicit SESSION_DRIVER
    | safe instead of crashing.
    */
    'driver' => env('SESSION_DRIVER', 'cookie'),

    'lifetime' => (int) env('SESSION_LIFETIME', 120),

    'expire_on_close' => env('SESSION_EXPIRE_ON_CLOSE', false),

    // Encrypted by default: with the cookie driver the whole session
    // payload travels in the cookie, so encrypt=false made it an
    // unsigned, client-forgeable blob (critical auth bypass via a
    // hand-crafted login_web_* payload, pentest 2026-12-29). Only an
    // explicit SESSION_ENCRYPT=false opts out, and even then the
    // session no longer authenticates API requests (sanctum guard=[]
    // and no unconditional StartSession in bootstrap/app.php).
    'encrypt' => env('SESSION_ENCRYPT', true),

    'files' => storage_path('framework/sessions'),

    'connection' => env('SESSION_CONNECTION'),

    'table' => env('SESSION_TABLE', 'sessions'),

    'store' => env('SESSION_STORE'),

    'lottery' => [2, 100],

    'cookie' => env(
        'SESSION_COOKIE',
        Str::slug(env('APP_NAME', 'laravel'), '_').'_session'
    ),

    'path' => env('SESSION_PATH', '/'),

    'domain' => env('SESSION_DOMAIN'),

    // Secure by default in production; explicit env still wins.
    'secure' => env('SESSION_SECURE_COOKIE', env('APP_ENV') === 'production'),

    'http_only' => env('SESSION_HTTP_ONLY', true),

    'same_site' => env('SESSION_SAME_SITE', 'lax'),

    'partitioned' => env('SESSION_PARTITIONED_COOKIE', false),

];

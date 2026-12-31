<?php

use Illuminate\Support\Str;

// Fail-closed cookie flags (2026-12-30): in production, encrypt and
// secure are forced true regardless of SESSION_ENCRYPT /
// SESSION_SECURE_COOKIE=false in the environment — a mis-set env var
// must not silently downgrade the session cookie to a forgeable,
// plaintext-transported blob. same_site is allow-listed
// (lax|strict|none); an invalid value falls back to lax, and
// same_site=none (cross-site cookie) requires secure, so without
// secure it is downgraded to lax instead of emitting a cookie
// browsers reject / that travels cross-site over plaintext.
$isProduction = env('APP_ENV') === 'production';
$envBool = static function ($value, bool $default): bool {
    if ($value === null) {
        return $default;
    }
    $parsed = filter_var($value, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE);

    return $parsed ?? $default;
};
$encrypt = $isProduction ? true : $envBool(env('SESSION_ENCRYPT'), true);
$secure = $isProduction ? true : $envBool(env('SESSION_SECURE_COOKIE'), false);
$sameSite = strtolower((string) env('SESSION_SAME_SITE', 'lax'));
if (! in_array($sameSite, ['lax', 'strict', 'none'], true)) {
    $sameSite = 'lax';
}
if ($sameSite === 'none' && ! $secure) {
    $sameSite = 'lax';
}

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
    // explicit SESSION_ENCRYPT=false opts out outside production
    // (production forces true, see top of file), and even then the
    // session no longer authenticates API requests (sanctum guard=[]
    // and no unconditional StartSession in bootstrap/app.php).
    'encrypt' => $encrypt,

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

    // Forced true in production (see fail-closed note above).
    'secure' => $secure,

    'http_only' => env('SESSION_HTTP_ONLY', true),

    'same_site' => $sameSite,

    'partitioned' => env('SESSION_PARTITIONED_COOKIE', false),

];

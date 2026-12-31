<?php

namespace App\Http\Controllers;

use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\OfflineSync\Services\OfflineSyncEngine;
use App\Models\AuditLog;
use App\Models\PasswordResetToken;
use App\Models\Session;
use App\Models\User;
use App\Notifications\ResetPassword as ResetPasswordNotification;
use App\Services\CaptchaService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;

class AuthController extends Controller
{
    /**
     * POST /api/auth/login
     *
     * Validates credentials, creates a Session record (7-day expiry, or
     * 30-day with remember_me),
     * updates lastLoginAt, and returns a plain token plus user profile.
     */
    public function login(Request $request)
    {
        self::trimEmailInput($request);
        $validated = $request->validate([
            'email' => ['required', 'string', 'email', 'max:255'],
            'password' => ['required', 'string'],
            'captcha_token' => ['nullable', 'string'],
            'remember_me' => ['nullable', 'boolean'],
            'device_name' => ['nullable', 'string', 'max:255'],
            'two_factor_code' => ['nullable', 'string', 'max:32'],
        ]);

        $ip = $request->ip();
        $email = self::normalizeEmail($validated['email']);
        $emailForCaptcha = $email;

        // Total-attempt limiter: EVERY login POST counts, whatever
        // the outcome. The failure-only limiter below never trips
        // on outcomes that are neither success nor credential
        // failure — 428 two-factor challenges (correct password, no
        // code: an unlimited password-verification/bcrypt oracle),
        // 403 inactive, captcha blocks — nor on password spraying
        // spread thin across accounts. Bounds are generous vs the
        // failure bounds so shared-NAT legitimate logins still fit:
        // 20 total/15m per email, 100 total/15m per IP. Success
        // never clears these (only the per-email failure key).
        $totalKeys = self::loginTotalLimiterKeys($ip, $email);
        foreach ($totalKeys as $key => $max) {
            if (RateLimiter::tooManyAttempts($key, $max)) {
                return response()->json(['message' => 'Too many login attempts. Please try again later.'], 429)
                    ->header('Retry-After', (string) max(1, RateLimiter::availableIn($key)));
            }
        }
        foreach (array_keys($totalKeys) as $key) {
            RateLimiter::hit($key, 15 * 60);
        }

        // CAPTCHA after 2 failures in 15m (per IP or per email) when enabled.
        // Frontend should show Turnstile widget when it receives 428 or
        // when /auth/login returns `captcha_required: true`.
        if (CaptchaService::shouldChallenge($ip, $emailForCaptcha)) {
            $token = $validated['captcha_token'] ?? $request->input('captcha_token');
            if (!CaptchaService::verify($token, $ip)) {
                return response()->json([
                    'message' => 'Captcha verification required',
                    'captcha_required' => true,
                ], 428);
            }
        }

        // Failure-only login limiting: successes never consume quota,
        // so shared-NAT (venue/office/carrier) users are not locked
        // out by legitimate logins. Per-email is the tight bound
        // (5 failures/15m); per-IP is looser (20 failures/15m).
        $loginKeys = self::loginLimiterKeys($ip, $email);
        foreach ($loginKeys as $key => $max) {
            if (RateLimiter::tooManyAttempts($key, $max)) {
                return response()->json(['message' => 'Too many login attempts. Please try again later.'], 429)
                    ->header('Retry-After', (string) max(1, RateLimiter::availableIn($key)));
            }
        }

        $user = self::findUserByEmail($email);

        // Mitigate timing-based email enumeration: always perform a bcrypt
        // verification even when the user does not exist, so response time is
        // uniform (~400ms) whether the email is unknown or the password is wrong.
        // The dummy hash is a valid bcrypt hash with cost 12, never matches any input.
        $dummyHash = '$2y$12$Mi6thFWFFYdofMs3jpA8PuRAekPRX3ywiZsv/27opJnbbTprjLnh2';
        $hashToCheck = $user ? $user->passwordHash : $dummyHash;
        $passwordValid = Hash::check($validated['password'], $hashToCheck);

        if (!$user || !$passwordValid) {
            // Record failure for CAPTCHA + throttle. Do not clear on non-existent user
            // to avoid leaking, but still count per-IP to slow enumeration.
            CaptchaService::recordFailure($ip, $emailForCaptcha);
            foreach ($loginKeys as $key => $max) {
                RateLimiter::hit($key, 15 * 60);
            }
            self::auditAuth($request, 'auth.login_failed', $user, 'failure',
                ['email_hash' => hash('sha256', $email)]);
            return response()->json(['message' => 'Invalid email or password'], 401);
        }

        // Snapshot the verified credential state. Immediately before
        // the session is issued the user row is re-fetched and
        // compared: a password/status change landing between
        // verification and issuance (concurrent reset, admin
        // suspension, CLI rotation) must not mint a session under
        // the old credential (2026-12-30).
        $verifiedHash = (string) $user->passwordHash;
        $verifiedPasswordChangedAt = $user->password_changed_at?->toDateTimeString();
        $verifiedStatus = (string) ($user->status ?? 'active');

        // Prevent suspended/disabled accounts from obtaining new sessions.
        // Keep the same generic 401 message to avoid revealing account status,
        // but distinguish with 403 if caller is auditing; we choose 403 with
        // a neutral message for compliance and monitoring.
        if (($user->status ?? 'active') !== 'active') {
            return response()->json(['message' => 'Account is not active'], 403);
        }

        // Two-factor challenge: an enrolled (confirmed) account must
        // present a valid TOTP/recovery code before any session is
        // issued. Missing code -> 428 {two_factor_required:true},
        // which the login page turns into a code field + resubmit.
        // Unenrolled admins are never locked out here, even when
        // REQUIRE_ADMIN_2FA is on (enrolment is surfaced instead).
        if ($user->hasTwoFactorEnabled()) {
            $twoFactorCode = trim((string) ($validated['two_factor_code'] ?? ''));
            if ($twoFactorCode === '') {
                return response()->json([
                    'message' => 'Two-factor authentication code required',
                    'two_factor_required' => true,
                ], 428);
            }
            if (! $user->verifyTwoFactorCode($twoFactorCode)) {
                CaptchaService::recordFailure($ip, $emailForCaptcha);
                foreach ($loginKeys as $key => $max) {
                    RateLimiter::hit($key, 15 * 60);
                }
                self::auditAuth($request, 'auth.two_factor_failed', $user, 'failure');
                return response()->json([
                    'message' => 'That code was not accepted.',
                    'two_factor_required' => true,
                    'errors' => ['two_factor_code' => ['That code was not accepted. Check your authenticator app and try again.']],
                ], 422);
            }
        }

        // Success → clear per-email failure counters (not per-IP: an
        // attacker must not reset the IP bound via their own login).
        CaptchaService::clearFailures($ip, $emailForCaptcha);
        RateLimiter::clear(array_key_last($loginKeys));

        // Re-fetch immediately before issuing: abort (401, no
        // session) if the credential or status changed since
        // verification.
        $freshUser = User::find($user->id);
        if (! $freshUser
            || ! hash_equals($verifiedHash, (string) $freshUser->passwordHash)
            || $verifiedPasswordChangedAt !== $freshUser->password_changed_at?->toDateTimeString()
            || $verifiedStatus !== (string) ($freshUser->status ?? 'active')
            || ($freshUser->status ?? 'active') !== 'active') {
            self::auditAuth($request, 'auth.login_failed', $freshUser ?? $user, 'failure',
                ['email_hash' => hash('sha256', $email), 'reason' => 'credential_changed_during_login']);

            return response()->json(['message' => 'Invalid email or password'], 401);
        }
        $user = $freshUser;

        $plainToken = Str::random(64);

        // Cap active sessions per user to prevent unbounded growth / DoS.
        // Keep the 5 most recent active sessions, revoke the oldest excess.
        $activeCount = $user->sessions()->whereNull('revokedAt')->where('expiresAt', '>', now())->count();
        if ($activeCount >= 5) {
            $excess = $activeCount - 4; // make room for the new one
            $oldestIds = $user->sessions()
                ->whereNull('revokedAt')
                ->where('expiresAt', '>', now())
                ->orderBy('createdAt')
                ->limit($excess)
                ->pluck('id');
            $user->sessions()->whereIn('id', $oldestIds)->update(['revokedAt' => now()]);
        }

        $rememberMe = (bool) ($validated['remember_me'] ?? false);
        $lifetimeMinutes = $rememberMe
            ? (int) config('sanctum.remember_expiration', 43200)
            : (int) config('sanctum.expiration', 10080);

        $session = Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plainToken),
            'expiresAt' => now()->addMinutes($lifetimeMinutes),
            'lastActivityAt' => now(),
            'credential_validated_at' => now(),
            'rememberMe' => $rememberMe,
            'ip_address' => $request->ip(),
            'user_agent' => substr((string) $request->userAgent(), 0, 512),
            'device_name' => $validated['device_name'] ?? null,
        ]);

        $user->update(['lastLoginAt' => now()]);
        self::auditAuth($request, 'auth.login_succeeded', $user, 'success',
            ['remember_me' => $rememberMe]);

        // Repair + load complete role data (role, role_id, roles pivot,
        // roleRelation) so the frontend never has to guess which shape
        // arrived — legacy rows may lack role_id or the role_user pivot.
        $user->refreshRoles();

        return response()->json([
            'token' => $plainToken,
            'must_change_password' => (bool) ($user->must_change_password ?? false),
            'two_factor_enrollment_required' => \App\Http\Middleware\BearerTokenAuth::requireAdminTwoFactor()
                && $user->isAdmin() && ! $user->hasTwoFactorEnabled(),
            'two_factor_setup_required' => $user->isAdmin() && !($user->two_factor_confirmed_at ?? null) && \App\Http\Middleware\BearerTokenAuth::requireAdminTwoFactor(),
            'remember_me' => $rememberMe,
            'expires_at' => $session->expiresAt->toIso8601String(),
            'user' => [
                'id' => $user->id,
                'email' => $user->email,
                'name' => $user->name,
                'role' => $user->role,
                'role_id' => $user->role_id,
                'roles' => $user->roles,
                'roleRelation' => $user->roleRelation,
            ],
        ]);
    }

    /**
     * POST /api/auth/register
     *
     * Validates input, hashes the password with bcrypt (cost 12), and creates
     * an attendee. To prevent email enumeration (409 leaks existence vs
     * login/forgot generic), always returns a generic 200 whether the email
     * already exists or was just created — same status, body and timing.
     * Uses a dummy Hash::make on the exists path to equalize bcrypt timing
     * (~400ms) so an attacker cannot distinguish via response time.
     */
    public function register(Request $request)
    {
        self::trimEmailInput($request);
        $validated = $request->validate([
            'name' => ['required', 'string', 'min:2', 'max:255'],
            'email' => ['required', 'string', 'email', 'max:255'],
            // max:72 — bcrypt silently truncates beyond 72 bytes, so a
            // longer password would not be the password the user typed.
            'password' => ['required', 'string', 'min:8', 'max:72', 'confirmed'],
            'terms_accepted' => ['required', 'accepted'],
            'captcha_token' => ['nullable', 'string'],
        ]);
        $validated['name'] = trim($validated['name']);

        // Bot gate: when Turnstile is enabled, registration requires a
        // verified token (login only challenges after failures; account
        // creation is the abuse surface). Disabled = no-op, as login.
        if (CaptchaService::isEnabled()
            && ! CaptchaService::verify($validated['captcha_token'] ?? null, $request->ip())) {
            return response()->json([
                'message' => 'Please complete the verification to continue.',
                'errors' => ['captcha_token' => ['Verification failed. Please try again.']],
            ], 422);
        }

        // Generic message used for both cases to avoid enumeration
        $email = self::normalizeEmail($validated['email']);
        // Truthful copy: no verification mail is sent and login is
        // not gated on verification, so do not promise an email.
        $genericMessage = 'If this email is not already registered, an account has been created. You can now sign in.';

        // Fast pre-check — but do not return 409. Use same timing as creation.
        if (self::findUserByEmail($email)) {
            // Equalize timing: Hash::make is ~400ms, matches creation path
            Hash::make($validated['password']);
            return response()->json(['message' => $genericMessage], 200);
        }

        try {
            // 'role' is not fillable (hardening against mass-assignment), use unguarded create
            $user = User::unguarded(fn() => User::create([
                'name' => $validated['name'],
                'email' => $email,
                'passwordHash' => Hash::make($validated['password']),
                'role' => 'attendee',
            ]));
        } catch (\Illuminate\Database\QueryException $e) {
            // Race: two concurrent creates for same email — second hits unique index
            if (str_contains($e->getMessage(), 'users_email_unique') || str_contains($e->getMessage(), 'users_email_lower_unique') || $e->getCode() === '23000') {
                Hash::make($validated['password']); // keep timing uniform
                return response()->json(['message' => $genericMessage], 200);
            }
            throw $e;
        }

        self::auditAuth($request, 'auth.registered', $user);

        // Do not return user object — that would leak existence via body difference
        return response()->json(['message' => $genericMessage], 200);
    }

    /**
     * POST /api/auth/forgot-password
     *
     * Always returns 200 with the same generic message (prevents email
     * enumeration). When the email exists, generates a random token, stores
     * a bcrypt hash of it with a 1-hour expiry, and sends the reset email.
     */
    public function forgotPassword(Request $request)
    {
        self::trimEmailInput($request);
        $validated = $request->validate([
            'email' => ['required', 'string', 'email', 'max:255'],
        ]);

        $user = self::findUserByEmail(self::normalizeEmail($validated['email']));

        if ($user) {
            $plainToken = Str::random(64);
            $tokenHash = Hash::make($plainToken);

            // A new request supersedes every earlier link.
            // Autocommit statements, no DB::transaction +
            // lockForUpdate (that shape aborts SQLSTATE 25P02 on
            // the Neon PgBouncer transaction-mode pooler). The
            // sibling snapshot is restored if creating the new
            // token fails, so a failed request does not strand
            // the user with every earlier link dead.
            \App\Support\AbortedConnectionGuard::clear('auth.forgot_password', (string) $user->id);
            $siblingIds = PasswordResetToken::where('userId', $user->id)
                ->whereNull('usedAt')
                ->pluck('id');
            if ($siblingIds->isNotEmpty()) {
                PasswordResetToken::whereIn('id', $siblingIds)
                    ->update(['usedAt' => now()]);
            }
            try {
                PasswordResetToken::create([
                    'userId' => $user->id,
                    'token' => $tokenHash,
                    'token_hash' => hash('sha256', $plainToken),
                    'expiresAt' => now()->addHour(),
                ]);
            } catch (\Throwable $e) {
                if ($siblingIds->isNotEmpty()) {
                    try {
                        PasswordResetToken::whereIn('id', $siblingIds)
                            ->update(['usedAt' => null]);
                    } catch (\Throwable) {
                        // Best-effort compensation; original error wins.
                    }
                }
                throw $e;
            }

            $user->notify(new ResetPasswordNotification($plainToken));
            self::auditAuth($request, 'auth.password_reset_requested', $user);
        } else {
            // Equalize timing with the exists path (bcrypt ~400ms),
            // matching login/register, so response time cannot be
            // used to enumerate accounts.
            Hash::make(Str::random(64));
        }

        return response()->json([
            'message' => 'If an account exists, a reset link has been sent',
        ]);
    }

    /**
     * POST /api/auth/reset-password
     *
     * Validates the token, checks expiry and prior use, hashes the new
     * password, marks the token used, and invalidates all existing sessions.
     *
     * Single-use is a conditional-claim UPDATE (usedAt still null
     * and unexpired), so two concurrent requests cannot both
     * consume the same token — without the DB::transaction +
     * lockForUpdate shape that aborts SQLSTATE 25P02 on the Neon
     * PgBouncer transaction-mode pooler.
     */
    /**
     * POST /api/auth/reset-password/validate (PRD step 190): lets the
     * reset page check a link on mount without consuming the token.
     * Always 200 with {valid: bool} so it cannot enumerate accounts;
     * throttled like the reset endpoint itself.
     */
    public function validateResetToken(Request $request)
    {
        $validated = $request->validate([
            'token' => ['required', 'string', 'max:256'],
        ]);
        $plainToken = $validated['token'];
        $token = PasswordResetToken::where('token_hash', hash('sha256', $plainToken))
            ->whereNull('usedAt')
            ->where('expiresAt', '>', now())
            ->first();

        return response()->json([
            'valid' => $token !== null && Hash::check($plainToken, $token->token),
        ]);
    }

    public function resetPassword(Request $request)
    {
        $validated = $request->validate([
            'token' => ['required', 'string', 'max:256'],
            'newPassword' => ['required', 'string', 'min:8', 'max:72'],
        ]);

        $plainToken = $validated['token'];
        $tokenHash = hash('sha256', $plainToken);

        \App\Support\AbortedConnectionGuard::clear('auth.reset_password');
        $token = PasswordResetToken::where('token_hash', $tokenHash)
            ->whereNull('usedAt')
            ->where('expiresAt', '>', now())
            ->first();

        if (! $token || ! Hash::check($plainToken, $token->token)) {
            return response()->json(['message' => 'This link has expired or is invalid'], 400);
        }

        $user = $token->user;
        // Defensive: token may point to a deleted user. Check
        // BEFORE consuming the token.
        if (! $user) {
            return response()->json(['message' => 'This link has expired or is invalid'], 400);
        }

        // Snapshot siblings for compensating restore if the
        // password write fails after the claim lands.
        $siblingIds = PasswordResetToken::where('userId', $token->userId)
            ->where('id', '!=', $token->id)
            ->whereNull('usedAt')
            ->pluck('id');

        // Conditional claim: exactly one concurrent request can
        // flip usedAt from null while the token is unexpired.
        $claimed = PasswordResetToken::whereKey($token->id)
            ->whereNull('usedAt')
            ->where('expiresAt', '>', now())
            ->update(['usedAt' => now()]);
        if ($claimed !== 1) {
            return response()->json(['message' => 'This link has expired or is invalid'], 400);
        }

        try {
            // Invalidate every sibling link: only this reset stands.
            // (The User updating hook does the same on the password
            // save below; explicit here so the ordering does not
            // depend on model events.)
            if ($siblingIds->isNotEmpty()) {
                PasswordResetToken::whereIn('id', $siblingIds)
                    ->update(['usedAt' => now()]);
            }
            // must_change_password is migration-guaranteed
            // (2026_12_19_000001); no Schema probe in the path.
            $user->forceFill([
                'passwordHash' => Hash::make($validated['newPassword']),
                'password_changed_at' => now(),
                'must_change_password' => false,
            ])->save();
        } catch (\Throwable $e) {
            // Password did not land: restore the claimed token and
            // its siblings so the emailed link still works.
            try {
                PasswordResetToken::whereKey($token->id)
                    ->update(['usedAt' => null]);
                if ($siblingIds->isNotEmpty()) {
                    PasswordResetToken::whereIn('id', $siblingIds)
                        ->update(['usedAt' => null]);
                }
            } catch (\Throwable) {
                // Best-effort compensation; original error wins.
            }
            throw $e;
        }

        // Session revocation must still happen, but must not 500 a
        // landed password change: BearerTokenAuth already rejects
        // sessions created before password_changed_at, so retry
        // once after clearing any aborted connection state, then
        // log. PAT revocation is likewise best-effort with retry
        // (autocommit: a caught 22P02 on a legacy bigint
        // tokenable_id cannot poison a transaction — there is none).
        try {
            $user->invalidateAllSessions();
        } catch (\Throwable $e) {
            try {
                \App\Support\AbortedConnectionGuard::clear('auth.reset_password.sessions', (string) $user->id);
                $user->invalidateAllSessions();
            } catch (\Throwable) {
                \Illuminate\Support\Facades\Log::error('password reset: session revocation failed', [
                    'user_id' => $user->id, 'error' => $e->getMessage(),
                ]);
            }
        }
        if (method_exists($user, 'tokens')) {
            try {
                $user->tokens()->delete();
            } catch (\Illuminate\Database\QueryException $e) {
                if ((string) $e->getCode() !== '22P02') {
                    try {
                        \App\Support\AbortedConnectionGuard::clear('auth.reset_password.tokens', (string) $user->id);
                        $user->tokens()->delete();
                    } catch (\Throwable) {
                        \Illuminate\Support\Facades\Log::error('password reset: PAT revocation failed', [
                            'user_id' => $user->id, 'error' => $e->getMessage(),
                        ]);
                    }
                }
            }
        }

        $result = $token;

        self::auditAuth($request, 'auth.password_reset_completed', $result->user);

        return response()->json(['message' => 'Password reset successfully']);
    }

    /**
     * PRD 278: audit authentication events. Never records passwords,
     * tokens, or the raw email of unknown accounts (sha256 only) so
     * the audit trail itself cannot become an enumeration oracle.
     */
    private static function auditAuth(Request $request, string $action, ?User $user, string $status = 'success', array $metadata = []): void
    {
        try {
            AuditLog::create([
                'user_id' => $user?->id,
                'action' => $action,
                'target_type' => User::class,
                'target_id' => $user?->id,
                'status' => $status,
                'source' => 'auth',
                'ip_address' => $request->ip(),
                'user_agent' => substr((string) $request->userAgent(), 0, 512),
                'compliance_classification' => 'internal',
                'retention_date' => now()->addYears(7),
                'metadata' => $metadata ?: null,
            ]);
        } catch (\Throwable) {
            // Auditing must never break authentication.
        }
    }

    private static function trimEmailInput(Request $request): void
    {
        if (is_string($request->input('email'))) {
            $request->merge(['email' => trim($request->input('email'))]);
        }
    }

    private static function normalizeEmail(string $email): string
    {
        return strtolower(trim($email));
    }

    /**
     * Case-insensitive lookup so legacy mixed-case rows still match
     * a normalized address (Postgres unique index is case-sensitive).
     * Oldest row wins deterministically if case-duplicates exist.
     */
    private static function findUserByEmail(string $normalizedEmail): ?User
    {
        return User::whereRaw('LOWER(email) = ?', [$normalizedEmail])
            ->orderBy('created_at')
            ->first();
    }

    /** @return array<string,int> limiter key => max failures / 15m */
    private static function loginLimiterKeys(?string $ip, string $email): array
    {
        return [
            'login-fail-ip:'.sha1((string) $ip) => 20,
            'login-fail-email:'.sha1($email) => 5,
        ];
    }

    /** @return array<string,int> limiter key => max total attempts / 15m */
    private static function loginTotalLimiterKeys(?string $ip, string $email): array
    {
        return [
            'login-total-ip:'.sha1((string) $ip) => 100,
            'login-total-email:'.sha1($email) => 20,
        ];
    }

    /**
     * GET /api/auth/me — returns the authenticated user.
     * Supports both Sanctum sessions and Bearer token auth.
     */
    public function me(Request $request)
    {
        $user = $request->user();

        if (! $user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $user->refreshRoles();

        return response()->json([
            'id' => $user->id,
            'email' => $user->email,
            'name' => $user->name,
            'role' => $user->role,
            'role_id' => $user->role_id,
            'roles' => $user->roles,
            'roleRelation' => $user->roleRelation,
        ]);
    }

    /**
     * POST /api/auth/logout — logs out, purges device tokens and offline queue.
     * Revokes the current Bearer session when present.
     */
    public function logout(Request $request)
    {
        $user = $request->user();

        if ($user) {
            // Unregister ONLY this device's push token when the
            // client sends it ({push_token|device_token|token});
            // other devices keep pushes + offline queues. Clients
            // may also DELETE /api/users/me/push-tokens {token}.
            $deviceToken = $request->input('push_token')
                ?? $request->input('device_token')
                ?? $request->input('token');
            if (is_string($deviceToken) && $deviceToken !== '') {
                $device = PushNotificationDevice::where('user_id', $user->id)
                    ->where('token_hash', hash('sha256', $deviceToken))
                    ->first();
                if ($device) {
                    $device->delete();
                    (new OfflineSyncEngine())->purgeDeviceOperations([$deviceToken]);
                }
            }

            // Revoke the current Sanctum personal access token, if
            // this request authenticated with one (the custom
            // Session token below is a separate credential).
            try {
                $accessToken = $user->currentAccessToken();
                if ($accessToken && method_exists($accessToken, 'delete')
                    && ! ($accessToken instanceof \Laravel\Sanctum\TransientToken)) {
                    $accessToken->delete();
                }
                // Also delete the PAT actually presented in the
                // header, scoped to this user: currentAccessToken
                // can be absent/stale (guard caching, scoped or
                // credential-stale PAT allowed through only for
                // logout), and logout must always revoke it.
                // bearerToken() is scheme-case-insensitive, matching
                // BearerTokenAuth: an exact-case 'Bearer ' gate here
                // let 'bearer <pat>' authenticate but survive logout.
                $presentedToken = $request->bearerToken();
                if ($presentedToken && str_contains($presentedToken, '|')) {
                    $presented = \Laravel\Sanctum\PersonalAccessToken::findToken($presentedToken);
                    if ($presented && (string) $presented->tokenable_id === (string) $user->id) {
                        $presented->delete();
                    }
                }
            } catch (\Throwable) {
                // personal_access_tokens may not exist in partial schemas.
            }

            // Revoke the current session credential if one was used.
            $plainToken = $request->bearerToken();
            if ($plainToken) {
                if (strlen($plainToken) >= 32) {
                    $session = Session::where('token', hash('sha256', $plainToken))
                        ->where('userId', $user->id)
                        ->whereNull('revokedAt')
                        ->first();
                    if ($session) {
                        $session->revoke();
                    }
                }
            }
        }

        if ($user) {
            self::auditAuth($request, 'auth.logout', $user);
        }

        // Bearer requests carry no started session (StartSession only
        // runs for stateful frontend origins now); touching
        // $request->session() unconditionally would 500 logout.
        if ($request->hasSession()) {
            Auth::guard('web')->logout();
            $request->session()->invalidate();
            $request->session()->regenerateToken();
        }

        return response()->json(['message' => 'Logged out successfully']);
    }
}

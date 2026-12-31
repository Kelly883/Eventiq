<?php

namespace App\Http\Middleware;

use App\Models\Session;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;

/**
 * Bearer <redacted> authentication for the token-based auth flow.
 *
 * Authenticates a request by EITHER an existing Sanctum session (cookie /
 * personal access token) OR a custom Bearer <redacted> issued by the login flow.
 *
 * Custom Bearer <redacted> are hashed with SHA-256 and looked up in the
 * `sessions` table. A matching, unexpired, non-revoked session authenticates
 * the request and attaches the associated user.
 *
 * IDLE TIMEOUT: Sessions are invalidated after SESSION_IDLE_TIMEOUT_MINUTES
 * (default 30) of inactivity. Each authenticated request updates lastActivityAt.
 *
 * Credential freshness (2026-12-30): a Sanctum PAT created before the
 * user's password_changed_at is rejected (401) — password rotation must
 * kill previously issued PATs even if revocation was missed — and a PAT
 * whose abilities do not include '*' is rejected (403) on these user
 * routes: scoped tokens must not silently gain full user access. The
 * unscoped admin-cli PAT (abilities ['*'], the Sanctum default) keeps
 * working. The same password_changed_at check applies to custom
 * sessions on both the Sanctum branch and the custom branch (a session
 * that itself performed the password change is exempt via
 * sessions.credential_validated_at, see Session::isCredentialStale()).
 *
 * Logout always revokes: POST api/auth/logout is allowed through for a
 * suspended / must-change-password / idle-expired / absolute-expired /
 * credential-stale custom session (and a scoped or stale PAT), the
 * credential is revoked, and the controller returns 200. A user must
 * always be able to sign out, whatever state the account is in.
 */
class BearerTokenAuth
{
    public function handle(Request $request, Closure $next): Response
    {
        $isLogout = trim($request->path(), '/') === 'api/auth/logout';

        // 1. Already authenticated via a Sanctum session or Sanctum token?
        try {
            $sanctumUser = Auth::guard('sanctum')->user();

            if ($sanctumUser) {
                // Framework parsing (case-insensitive scheme): an
                // exact-case 'Bearer ' gate let 'bearer <pat>' skip
                // every PAT restriction below while Sanctum still
                // authenticated the request (audit 2026-12-30 #2).
                $plainToken = $request->bearerToken();
                if ($plainToken !== null && $plainToken !== '') {

                    if (str_contains($plainToken, '|')) {
                        $accessToken = \Laravel\Sanctum\PersonalAccessToken::findToken($plainToken);

                        if (!$accessToken
                            || ($accessToken->expires_at && $accessToken->expires_at->isPast())
                            || (string) $accessToken->tokenable_id !== (string) $sanctumUser->getKey()) {
                            return response()->json(['message' => 'Unauthorized'], 401);
                        }

                        if (! $isLogout) {
                            // PAT issued before the last password change
                            // is dead, even if revocation was missed.
                            if ($sanctumUser->password_changed_at
                                && $accessToken->created_at
                                && $accessToken->created_at->lt($sanctumUser->password_changed_at)) {
                                return response()->json(['message' => 'Unauthorized'], 401);
                            }

                            // Scoped PATs get no user-route access; only
                            // unscoped ('*') tokens (e.g. admin-cli) do.
                            $abilities = $accessToken->abilities ?? ['*'];
                            if (! is_array($abilities) || ! in_array('*', $abilities, true)) {
                                return response()->json([
                                    'message' => 'This token is not authorized for this route.',
                                ], 403);
                            }
                        }
                    } else {
                        $session = Session::where('token', hash('sha256', $plainToken))
                            ->whereNull('revokedAt')
                            ->first();

                        if (!$session) {
                            return response()->json(['message' => 'Unauthorized'], 401);
                        }

                        if ((string) $session->userId !== (string) $sanctumUser->getKey()) {
                            return response()->json(['message' => 'Unauthorized'], 401);
                        }

                        if ($isLogout) {
                            $session->revoke();
                        } else {
                            if ($session->isIdleExpired()) {
                                $session->revoke();
                                return response()->json(['message' => 'Session expired due to inactivity'], 401);
                            }
                            if (!$session->expiresAt->isFuture()) {
                                $session->revoke();
                                return response()->json(['message' => 'Session expired'], 401);
                            }
                            if ($session->isCredentialStale($sanctumUser)) {
                                return response()->json(['message' => 'Unauthorized'], 401);
                            }
                            $this->recordActivityBestEffort($session);
                        }
                        $request->attributes->set('auth_session', $session);
                    }
                }

                if ($blocked = $this->accountGuard($request, $sanctumUser)) {
                    return $blocked;
                }

                $request->setUserResolver(fn () => $sanctumUser);

                // Gate/policies resolve the user from the auth manager's default
                // guard (not the request resolver), so register the user there too.
                // Without this every $this->authorize() behind this middleware
                // silently denies (403) for non-admins in real HTTP requests,
                // while tests pass because actingAs() switches the default guard.
                Auth::setUser($sanctumUser);

                return $next($request);
            }
        } catch (\Throwable $e) {
            // Fall through to the custom Bearer <redacted> below.
            // Logged, not silent: a swallowed DB error inside an
            // outer transaction poisons every later statement with
            // 25P02 (become-organizer prod 500s, 2026-12-27/28) and
            // this catch is where the primary error would hide.
            \Illuminate\Support\Facades\Log::warning('bearer.sanctum_path_failed', [
                'error' => $e->getMessage(),
                'class' => get_class($e),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
            ]);
        }

        // 2. Try the custom Bearer <redacted> issued by POST /api/auth/login.
        $plainToken = $request->bearerToken();

        if ($plainToken !== null && $plainToken !== '') {

            // Reject abnormally long tokens before hashing to avoid DoS
            // (10MB token → hash + DB lookup). Legit tokens are 64 chars.
            if ($plainToken === '' || $plainToken === '0' || strlen($plainToken) > 256) {
                return response()->json(['message' => 'Unauthorized'], 401);
            }

            // Avoid logging the plain token; hash is safe to query.
            if (strlen($plainToken) < 32) {
                return response()->json(['message' => 'Unauthorized'], 401);
            }

            $session = Session::where('token', hash('sha256', $plainToken))
                ->whereNull('revokedAt')
                ->first();

            if ($session) {
                $user = $session->user;

                if ($isLogout) {
                    // Logout always revokes, whatever state the
                    // session/account is in (suspended, must-change,
                    // idle/absolute-expired, credential-stale, even an
                    // orphaned session whose user row is gone). The
                    // controller returns 200.
                    $session->revoke();
                    $request->setUserResolver(fn () => $user);
                    $request->attributes->set('auth_session', $session);
                    if ($user) {
                        Auth::setUser($user);
                    }

                    return $next($request);
                }

                // Check absolute expiration
                if (!$session->expiresAt->isFuture()) {
                    $session->revoke();
                    return response()->json(['message' => 'Session expired'], 401);
                }

                // Check idle timeout
                if ($session->isIdleExpired()) {
                    $session->revoke();
                    return response()->json(['message' => 'Session expired due to inactivity'], 401);
                }

                // Concurrent session invalidation defense: if password was changed
                // after this session was created (and this session did not
                // itself perform/validate that change), reject even if not
                // yet revoked (covers race where login creates session after
                // invalidateAllSessions).
                if ($session->isCredentialStale($user)) {
                    return response()->json(['message' => 'Unauthorized'], 401);
                }

                if ($blocked = $this->accountGuard($request, $user)) {
                    return $blocked;
                }

                // Record activity on successful auth (sliding expiration)
                $this->recordActivityBestEffort($session);

                $request->setUserResolver(fn () => $user);
                $request->attributes->set('auth_session', $session);

                // See note above: Gate/policies read the user from the auth
                // manager, not from the request resolver.
                Auth::setUser($user);

                return $next($request);
            }
        }

        return response()->json(['message' => 'Unauthorized'], 401);
    }


    /**
     * Best-effort activity stamp, savepoint-wrapped: if the write
     * fails inside an outer transaction, rolling back to the
     * savepoint keeps the outer transaction usable instead of
     * poisoning every later statement with 25P02.
     */
    private function recordActivityBestEffort(Session $session): void
    {
        try {
            \App\Support\SafeSavepoint::run(
                'bearer.record_activity',
                fn () => $session->recordActivity(),
            );
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('bearer.record_activity_failed', [
                'error' => $e->getMessage(),
                'class' => get_class($e),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                'sql' => $e instanceof \Illuminate\Database\QueryException
                    ? $e->getSql() : null,
            ]);
        }
    }

    /**
     * Canonical REQUIRE_ADMIN_2FA reading: config/security.php is the
     * primary key; config/setup.php carries the same env var for
     * legacy readers. Either being true enables the requirement, so
     * the two keys can never disagree into a fail-open.
     */
    public static function requireAdminTwoFactor(): bool
    {
        return (bool) config('security.require_admin_2fa', false)
            || (bool) config('setup.require_admin_2fa', false);
    }

    /**
     * Account-state gate for every bearer-authenticated request.
     * Previously a suspended/pending account's existing token kept
     * working indefinitely (only login checked status), and a
     * creator-set admin password was never forced to rotate.
     *
     * Gates: inactive account, must-change-password, and (when
     * REQUIRE_ADMIN_2FA is on) admin/superadmin without confirmed
     * TOTP. The latter two each carry an allow-list of the endpoints
     * needed to resolve them; when both apply the allow-lists are
     * unioned so neither gate deadlocks the other. Logout is always
     * allowed through (it revokes the credential).
     */
    private function accountGuard(Request $request, $user): ?Response
    {
        if (! $user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        $path = trim($request->path(), '/');

        if ($path === 'api/auth/logout') {
            return null;
        }

        if (method_exists($user, 'isActiveAccount') && ! $user->isActiveAccount()) {
            return response()->json(['message' => 'Account is not active'], 403);
        }

        $allowed = null;
        $blockedResponse = null;

        if (! empty($user->must_change_password)) {
            // Only the endpoints needed to rotate the password (and
            // sign out / read own profile) stay reachable.
            $allowed = [
                'api/users/me/password',
                'api/auth/me',
                'api/auth/logout',
            ];
            $blockedResponse = response()->json([
                'message' => 'Password change required before continuing.',
                'password_change_required' => true,
            ], 403);
        }

        if (self::requireAdminTwoFactor()
            && method_exists($user, 'isAdmin') && $user->isAdmin()
            && ! (method_exists($user, 'hasTwoFactorEnabled')
                ? $user->hasTwoFactorEnabled()
                : ! empty($user->two_factor_confirmed_at))) {
            // Backend enforcement, not just a login flag: an
            // unenrolled admin may only read own profile, sign out,
            // and run the 2FA setup/confirm flow (status included —
            // the enrolment UI reads it first).
            $twoFactorAllowed = [
                'api/auth/me',
                'api/auth/logout',
                'api/auth/2fa/status',
                'api/auth/2fa/setup',
                'api/auth/2fa/confirm',
            ];
            $allowed = $allowed === null
                ? $twoFactorAllowed
                : array_values(array_unique(array_merge($allowed, $twoFactorAllowed)));
            // 2FA block wins the response shape when both apply:
            // enrolment is reachable either way via the union.
            $blockedResponse = response()->json([
                'message' => 'Two-factor authentication setup is required before continuing.',
                'two_factor_setup_required' => true,
            ], 403);
        }

        if ($allowed !== null && ! in_array($path, $allowed, true)) {
            return $blockedResponse;
        }

        return null;
    }
}

<?php

namespace App\Http\Middleware;

use App\Models\Session;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;

/**
 * Bearer token authentication for the token-based auth flow.
 *
 * Authenticates a request by EITHER an existing Sanctum session (cookie /
 * personal access token) OR a custom Bearer token issued by the login flow.
 *
 * Custom Bearer tokens are hashed with SHA-256 and looked up in the
 * `sessions` table. A matching, unexpired, non-revoked session authenticates
 * the request and attaches the associated user.
 *
 * IDLE TIMEOUT: Sessions are invalidated after SESSION_IDLE_TIMEOUT_MINUTES
 * (default 30) of inactivity. Each authenticated request updates lastActivityAt.
 */
class BearerTokenAuth
{
    public function handle(Request $request, Closure $next): Response
    {
        // 1. Already authenticated via a Sanctum session or Sanctum token?
        try {
            $sanctumUser = Auth::guard('sanctum')->user();

            if ($sanctumUser) {
                $header = $request->header('Authorization', '');
                if (str_starts_with($header, 'Bearer ')) {
                    $plainToken = substr($header, 7);

                    if (str_contains($plainToken, '|')) {
                        $accessToken = \Laravel\Sanctum\PersonalAccessToken::findToken($plainToken);

                        if (!$accessToken
                            || ($accessToken->expires_at && $accessToken->expires_at->isPast())
                            || (string) $accessToken->tokenable_id !== (string) $sanctumUser->getKey()) {
                            return response()->json(['message' => 'Unauthorized'], 401);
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

                        if ($session->isIdleExpired()) {
                            $session->revoke();
                            return response()->json(['message' => 'Session expired due to inactivity'], 401);
                        }
                        if (!$session->expiresAt->isFuture()) {
                            $session->revoke();
                            return response()->json(['message' => 'Session expired'], 401);
                        }
                        $this->recordActivityBestEffort($session);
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
            // Fall through to the custom Bearer check below.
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

        // 2. Try the custom Bearer token issued by POST /api/auth/login.
        $header = $request->header('Authorization', '');

        if (str_starts_with($header, 'Bearer ')) {
            $plainToken = substr($header, 7);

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

                $user = $session->user;
                // Concurrent session invalidation defense: if password was changed
                // after this session was created, reject even if not yet revoked
                // (covers race where login creates session after invalidateAllSessions).
                if ($user && $user->password_changed_at && $session->createdAt) {
                    if ($session->createdAt->lt($user->password_changed_at)) {
                        return response()->json(['message' => 'Unauthorized'], 401);
                    }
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
     * Account-state gate for every bearer-authenticated request.
     * Previously a suspended/pending account's existing token kept
     * working indefinitely (only login checked status), and a
     * creator-set admin password was never forced to rotate.
     */
    private function accountGuard(Request $request, $user): ?Response
    {
        if (! $user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        if (method_exists($user, 'isActiveAccount') && ! $user->isActiveAccount()) {
            return response()->json(['message' => 'Account is not active'], 403);
        }

        if (! empty($user->must_change_password)) {
            // Only the endpoints needed to rotate the password (and
            // sign out / read own profile) stay reachable.
            $allowed = [
                'api/users/me/password',
                'api/auth/me',
                'api/auth/logout',
            ];
            if (! in_array(trim($request->path(), '/'), $allowed, true)) {
                return response()->json([
                    'message' => 'Password change required before continuing.',
                    'password_change_required' => true,
                ], 403);
            }
        }

        return null;
    }
}

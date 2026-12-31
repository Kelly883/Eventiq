<?php

namespace App\Http\Middleware;

use App\Models\Session;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;

class OptionalBearer
{
    public function handle(Request $request, Closure $next): Response
    {
        try {
            $sanctumUser = Auth::guard('sanctum')->user();
            if ($sanctumUser && ((method_exists($sanctumUser, 'isActiveAccount') && ! $sanctumUser->isActiveAccount())
                || ! empty($sanctumUser->must_change_password))) {
                $sanctumUser = null; // suspended/must-change = guest, same as custom path
            }
            if ($sanctumUser) {
                // Same credential-freshness gate as BearerTokenAuth:
                // a scoped PAT, or one predating password_changed_at,
                // is a guest on public routes, never authenticated.
                // Framework parsing (case-insensitive scheme), same
                // as BearerTokenAuth: 'bearer <pat>' must not skip
                // the scoped/stale PAT gate (audit 2026-12-30 #2).
                $plainToken = $request->bearerToken();
                if ($plainToken !== null && str_contains($plainToken, '|')) {
                    $accessToken = \Laravel\Sanctum\PersonalAccessToken::findToken($plainToken);
                    $abilities = $accessToken?->abilities ?? ['*'];
                    if (! $accessToken
                        || ! is_array($abilities) || ! in_array('*', $abilities, true)
                        || ($sanctumUser->password_changed_at && $accessToken->created_at
                            && $accessToken->created_at->lt($sanctumUser->password_changed_at))) {
                        return $next($request);
                    }
                }
                // Same account-state gate as the custom-session path
                // below (and BearerTokenAuth): a suspended/pending or
                // must-rotate-password account must not be treated as
                // authenticated on public routes just because it
                // presented a Sanctum PAT. Ineligible = guest here,
                // never an error (public endpoint semantics).
                if (! $this->accountEligible($sanctumUser)) {
                    return $next($request);
                }
                $request->setUserResolver(fn () => $sanctumUser);
                // Gate/policies read the auth manager, not the
                // request resolver (see BearerTokenAuth).
                Auth::setUser($sanctumUser);

                return $next($request);
            }
        } catch (\Throwable $e) {
            // Logged, not silent: swallowed DB errors upstream
            // are where 25P02 primaries hide (prod 2026-12-28).
            \Illuminate\Support\Facades\Log::warning('optional_bearer.sanctum_path_failed', [
                'error' => $e->getMessage(),
                'class' => get_class($e),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                'sql' => $e instanceof \Illuminate\Database\QueryException
                    ? $e->getSql() : null,
            ]);
        }

        $plainToken = $request->bearerToken();
        if ($plainToken !== null && $plainToken !== '') {
            if ($plainToken === '' || $plainToken === '0' || strlen($plainToken) > 256 || strlen($plainToken) < 32) {
                // Invalid token format -> treat as unauthenticated, don't leak 401 for public endpoints
                return $next($request);
            }
            $session = Session::where('token', hash('sha256', $plainToken))
                ->whereNull('revokedAt')
                ->where('expiresAt', '>', now())
                ->first();
            if ($session && !$session->isIdleExpired()) {
                $user = $session->user;
                if (! $this->accountEligible($user)) {
                    return $next($request);
                }
                if ($session->isCredentialStale($user)) {
                    return $next($request);
                }
                if ($user) {
                    $request->setUserResolver(fn () => $user);
                    $request->attributes->set('auth_session', $session);
                    Auth::setUser($user);
                }
            }
        }
        return $next($request);
    }

    private function accountEligible($user): bool
    {
        return $user
            && (! method_exists($user, 'isActiveAccount') || $user->isActiveAccount())
            && empty($user->must_change_password);
    }
}

<?php

namespace App\Http\Middleware;

use App\Features\admin\Support\PlatformSettings;
use App\Models\Session;
use App\Models\User;
use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;

/**
 * platform.maintenance_mode consumer: when on, non-admin API
 * traffic gets 503. Admins (resolved from the Sanctum guard or
 * the custom login session token, since this runs before route
 * auth) keep full access so they can turn it back off. Login,
 * first-admin setup, and payment webhooks stay reachable —
 * blocking webhooks would lose money events, and blocking login
 * would lock admins out of the console that disables maintenance.
 *
 * Audit #105: the bypass applies the SAME credential-eligibility
 * checks as BearerTokenAuth — PAT scope ('*' only) and
 * password-change freshness, custom-session idle/absolute expiry
 * and credential staleness, active account, must-change-password
 * and required-admin-2FA allow-lists. A stale/revoked-in-effect
 * admin credential is treated as unauthenticated here, exactly as
 * downstream route auth would treat it.
 */
class MaintenanceMode
{
    private const EXEMPT_PATHS = [
        'api/auth/login',
        'api/auth/admin-setup',
        'api/auth/forgot-password',
        'api/auth/reset-password',
    ];

    private const EXEMPT_PREFIXES = [
        'api/webhooks/',
        'api/payments/paystack/webhook',
        'api/payments/flutterwave/webhook',
    ];

    public function handle(Request $request, Closure $next): Response
    {
        if (! PlatformSettings::maintenanceMode()) {
            return $next($request);
        }

        $path = trim($request->path(), '/');
        if (in_array($path, self::EXEMPT_PATHS, true)) {
            return $next($request);
        }
        foreach (self::EXEMPT_PREFIXES as $prefix) {
            if (str_starts_with($path, $prefix)) {
                return $next($request);
            }
        }

        $user = $this->resolveUser($request);
        if ($user && $user->isAdmin() && $this->accountEligible($user, $path)) {
            return $next($request);
        }

        return response()->json([
            'message' => 'The platform is temporarily down for maintenance.',
            'maintenance' => true,
        ], 503, ['Retry-After' => '300']);
    }

    /**
     * Mirror of BearerTokenAuth::accountGuard, as a boolean: active
     * account, and must-change-password / required-2FA admins only
     * reach the endpoints that resolve those states (downstream
     * auth enforces the same allow-lists).
     */
    private function accountEligible(User $user, string $path): bool
    {
        if (! $user->isActiveAccount()) {
            return false;
        }

        $allowed = null;
        if (! empty($user->must_change_password)) {
            $allowed = ['api/users/me/password', 'api/auth/me', 'api/auth/logout'];
        }
        if (BearerTokenAuth::requireAdminTwoFactor()
            && $user->isAdmin()
            && ! (method_exists($user, 'hasTwoFactorEnabled')
                ? $user->hasTwoFactorEnabled()
                : ! empty($user->two_factor_confirmed_at))) {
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
        }

        return $allowed === null || in_array($path, $allowed, true);
    }

    /** PAT eligibility: unexpired, unscoped ('*'), not pre-password-change. */
    private function patEligibleUser(string $plain): ?User
    {
        if ($plain === '' || strlen($plain) > 256 || ! str_contains($plain, '|')) {
            return null;
        }
        try {
            $token = \Laravel\Sanctum\PersonalAccessToken::findToken($plain);
            if (! $token
                || ($token->expires_at && $token->expires_at->isPast())
                || ! $token->tokenable instanceof User) {
                return null;
            }
            $user = $token->tokenable;
            if ($user->password_changed_at
                && $token->created_at
                && $token->created_at->lt($user->password_changed_at)) {
                return null;
            }
            $abilities = $token->abilities ?? ['*'];
            if (! is_array($abilities) || ! in_array('*', $abilities, true)) {
                return null;
            }

            return $user;
        } catch (\Throwable $e) {
            $this->logResolveFailure($e);

            return null;
        }
    }

    /** Custom-session eligibility: absolute + idle expiry, credential freshness. */
    private function sessionEligibleUser(string $plain): ?User
    {
        if ($plain === '' || strlen($plain) < 32 || strlen($plain) > 256
            || str_contains($plain, '|')) {
            return null;
        }
        try {
            $session = Session::where('token', hash('sha256', $plain))
                ->whereNull('revokedAt')
                ->first();
            if (! $session || ! $session->expiresAt?->isFuture()) {
                return null;
            }
            if ($session->isIdleExpired()) {
                return null;
            }
            $user = $session->user;
            if (! $user instanceof User || $session->isCredentialStale($user)) {
                return null;
            }

            return $user;
        } catch (\Throwable $e) {
            $this->logResolveFailure($e);

            return null;
        }
    }

    private function resolveUser(Request $request): ?User
    {
        // Framework parsing (case-insensitive scheme), matching
        // BearerTokenAuth: 'bearer <token>' must not skip checks.
        $plain = $request->bearerToken();

        try {
            $sanctumUser = Auth::guard('sanctum')->user();
            if ($sanctumUser instanceof User) {
                if ($plain === null || $plain === '') {
                    // Cookie/session guard user, no bearer credential
                    // to re-validate.
                    return $sanctumUser;
                }
                // A bearer credential is present: it must itself be
                // eligible AND belong to the guard user.
                $credentialUser = str_contains($plain, '|')
                    ? $this->patEligibleUser($plain)
                    : $this->sessionEligibleUser($plain);

                return $credentialUser
                    && (string) $credentialUser->getKey() === (string) $sanctumUser->getKey()
                    ? $sanctumUser
                    : null;
            }
        } catch (\Throwable $e) {
            $this->logResolveFailure($e);
        }

        if ($plain === null || $plain === '') {
            return null;
        }

        return str_contains($plain, '|')
            ? $this->patEligibleUser($plain)
            : $this->sessionEligibleUser($plain);
    }

    private function logResolveFailure(\Throwable $e): void
    {
        \Illuminate\Support\Facades\Log::warning('maintenance.resolve_user_failed', [
            'error' => $e->getMessage(),
            'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
            'sql' => $e instanceof \Illuminate\Database\QueryException
                ? $e->getSql() : null,
        ]);
    }
}

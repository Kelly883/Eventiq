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
        if ($user && $user->isAdmin() && $user->isActiveAccount()) {
            return $next($request);
        }

        return response()->json([
            'message' => 'The platform is temporarily down for maintenance.',
            'maintenance' => true,
        ], 503, ['Retry-After' => '300']);
    }

    private function resolveUser(Request $request): ?User
    {
        try {
            $sanctumUser = Auth::guard('sanctum')->user();
            if ($sanctumUser instanceof User) {
                return $sanctumUser;
            }
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('maintenance.resolve_user_failed', [
                'error' => $e->getMessage(),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                'sql' => $e instanceof \Illuminate\Database\QueryException
                    ? $e->getSql() : null,
            ]);
        }

        $header = $request->header('Authorization', '');
        if (str_starts_with($header, 'Bearer ')) {
            $plain = substr($header, 7);
            if ($plain !== '' && str_contains($plain, '|') && strlen($plain) <= 256) {
                try {
                    $token = \Laravel\Sanctum\PersonalAccessToken::findToken($plain);
                    if ($token && (! $token->expires_at || $token->expires_at->isFuture())
                        && $token->tokenable instanceof User) {
                        return $token->tokenable;
                    }
                } catch (\Throwable $e) {
                    \Illuminate\Support\Facades\Log::warning('maintenance.resolve_user_failed', [
                        'error' => $e->getMessage(),
                        'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                            ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                        'sql' => $e instanceof \Illuminate\Database\QueryException
                            ? $e->getSql() : null,
                    ]);
                }
            }
            if ($plain !== '' && ! str_contains($plain, '|') && strlen($plain) <= 256) {
                try {
                    $session = Session::where('token', hash('sha256', $plain))
                        ->whereNull('revokedAt')
                        ->first();
                    if ($session && $session->expiresAt?->isFuture()) {
                        return $session->user;
                    }
                } catch (\Throwable $e) {
                    \Illuminate\Support\Facades\Log::warning('maintenance.resolve_user_failed', [
                        'error' => $e->getMessage(),
                        'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                            ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                        'sql' => $e instanceof \Illuminate\Database\QueryException
                            ? $e->getSql() : null,
                    ]);
                }
            }
        }

        return null;
    }
}

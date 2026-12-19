<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Routing\Middleware\ThrottleRequests;

/**
 * Fallback rate limit for mutating API routes.
 *
 * Historically only routes that remembered an explicit
 * `throttle:<name>` were limited at all (55 of ~160 mutating routes
 * had none, including create-payment-intent, venue check-in,
 * offline-sync, api-keys and payout methods). This applies the
 * generic `api` limiter (60/min per user, else per IP) to every
 * POST/PUT/PATCH/DELETE under /api that does not already carry a
 * throttle middleware, so new routes are limited by default and
 * routes with a deliberate stricter/looser named limiter keep it.
 *
 * Excluded, deliberately:
 *  - payment webhooks (signature-verified; gateway IPs are shared,
 *    and they already carry throttle:webhooks) — throttling them
 *    harder would drop legitimate payment confirmations;
 *  - health checks (must stay answerable under load).
 * Read-only (GET/HEAD/OPTIONS) routes are untouched: several carry
 * their own discovery/list limiters and dashboard polling is legit.
 */
class ThrottleMutatingApiRequests extends ThrottleRequests
{
    private const MUTATING = ['POST', 'PUT', 'PATCH', 'DELETE'];

    private const EXCLUDED_PATHS = [
        'api/webhooks/*',
        'api/payments/paystack/webhook',
        'api/payments/flutterwave/webhook',
        'api/health',
        'api/health/*',
        'health',
        'up',
    ];

    public function handle($request, Closure $next, $maxAttempts = 60, $decayMinutes = 1, $prefix = '')
    {
        if (! $this->shouldThrottle($request)) {
            return $next($request);
        }

        return parent::handle($request, $next, 'api');
    }

    private function shouldThrottle(Request $request): bool
    {
        if (! in_array($request->method(), self::MUTATING, true)) {
            return false;
        }

        if ($request->is(...self::EXCLUDED_PATHS)) {
            return false;
        }

        // A route with its own throttle:* keeps exactly that limiter.
        $route = $request->route();
        if ($route !== null) {
            foreach ($route->gatherMiddleware() as $middleware) {
                if (is_string($middleware) && stripos($middleware, 'throttle') !== false) {
                    return false;
                }
            }
        }

        return true;
    }
}

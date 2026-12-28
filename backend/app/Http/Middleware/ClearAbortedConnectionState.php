<?php

namespace App\Http\Middleware;

use App\Support\AbortedConnectionGuard;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Last middleware before the controller on API routes: clear an
 * aborted-transaction connection state inherited from upstream
 * (auth/throttle/settings best-effort writes, or a pooled server
 * connection returned aborted) so the controller's first
 * statement is not a 25P02 500.
 *
 * Production 2026-12-27/28: become-organizer and create-event
 * both 500ed this way; per-controller clearing does not scale to
 * every endpoint. Read-only routes were originally untouched on
 * the theory a poisoned read fails loudly and the next mutating
 * request clears it — production 2026-12-28 disproved that:
 * cart price/availability verify, public events list/detail and
 * availability all 500ed for a window while categories/search
 * (no ticket-tier load) stayed up, then recovered untouched.
 * A buyer-facing read must self-heal the same way a write does,
 * so every api/* method clears; web routes are untouched.
 */
class ClearAbortedConnectionState
{
    public function handle(Request $request, Closure $next): Response
    {
        if ($request->is('api/*')) {
            AbortedConnectionGuard::clear(
                $request->method().' /'.ltrim($request->path(), '/'),
                $request->user()?->getKey() !== null
                    ? (string) $request->user()->getKey()
                    : null,
            );
        }

        return $next($request);
    }
}

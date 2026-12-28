<?php

namespace App\Http\Middleware;

use App\Support\AbortedConnectionGuard;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Last middleware before the controller on mutating API routes:
 * clear an aborted-transaction connection state inherited from
 * upstream (auth/throttle/settings best-effort writes, or a
 * pooled server connection returned aborted) so the controller's
 * first statement is not a 25P02 500.
 *
 * Production 2026-12-27/28: become-organizer and create-event
 * both 500ed this way; per-controller clearing does not scale to
 * every mutating endpoint. Read-only routes are untouched — a
 * poisoned read fails loudly on its own and the next mutating
 * request clears the state.
 */
class ClearAbortedConnectionState
{
    private const MUTATING = ['POST', 'PUT', 'PATCH', 'DELETE'];

    public function handle(Request $request, Closure $next): Response
    {
        if (in_array($request->method(), self::MUTATING, true)) {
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

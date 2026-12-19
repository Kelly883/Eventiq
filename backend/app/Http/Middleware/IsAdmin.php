<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Admin gate. One canonical definition (User::isAdmin, which
 * includes superadmins) — the previous hasRole('admin') fallback
 * disagreed with authorize() checks for superadmin-only accounts.
 */
class IsAdmin
{
    public function handle(Request $request, Closure $next): Response
    {
        $user = $request->user();

        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        if (! $user->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        return $next($request);
    }
}

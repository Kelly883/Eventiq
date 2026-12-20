<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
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
            Log::channel('audit')->warning('admin_access_denied', [
                'user_id' => null, 'path' => $request->path(),
                'method' => $request->method(), 'ip' => $request->ip(), 'status' => 401,
            ]);
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        if (! $user->isAdmin()) {
            // PRD 271: log failed admin access attempts for monitoring.
            Log::channel('audit')->warning('admin_access_denied', [
                'user_id' => $user->id, 'path' => $request->path(),
                'method' => $request->method(), 'ip' => $request->ip(), 'status' => 403,
            ]);
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        return $next($request);
    }
}

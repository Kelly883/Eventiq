<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

class CheckRole
{
    public function handle(Request $request, Closure $next, string $role): Response
    {
        $user = $request->user();
        $allowed = $user && match ($role) {
            'admin' => $user->isAdmin(),
            'superadmin', 'super_admin', 'super-admin' => $user->isSuperAdmin(),
            default => $user->hasRole($role),
        };
        if (! $allowed) {
            return response()->json(['error' => 'Unauthorized'], 403);
        }

        return $next($request);
    }
}

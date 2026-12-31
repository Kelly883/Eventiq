<?php

namespace App\Http\Controllers;

use App\Models\Role;
use App\Models\User;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;

class AdminSetupController extends Controller
{
    /**
     * Every spelling of an administrative role that exists in this
     * codebase (role column, role_id and the role_user pivot are all
     * sources of truth in different subsystems). A superadmin must
     * count toward the bootstrap limit exactly like an admin —
     * otherwise a platform whose only privileged account is a
     * superadmin would still expose first-admin registration.
     */
    private const ADMIN_ROLE_NAMES = ['admin', 'superadmin', 'super_admin', 'super-admin'];

    /** Cache lock serialising concurrent bootstrap attempts. */
    private const BOOTSTRAP_LOCK = 'admin-setup:bootstrap';

    /**
     * GET /api/auth/admin-setup
     *
     * Returns only whether the platform still needs initial admin
     * bootstrap — no counts or limits, which would leak how many
     * privileged accounts exist. The frontend needs nothing else.
     * Throttled via the admin-setup-check limiter (routes/api.php).
     */
    public function index(Request $request): JsonResponse
    {
        return response()->json([
            'required' => $this->adminCount() < $this->maxAdmins(),
        ]);
    }

    /**
     * POST /api/auth/admin-setup
     *
     * One-time bootstrap endpoint: creates the first platform
     * administrator(s), up to config('setup.admin_limit'). Once the
     * limit is reached it returns a generic 404. The caller must
     * also present the ADMIN_SETUP_TOKEN via the
     * X-Admin-Setup-Token header or a setup_token body field; a
     * missing/wrong token — or an unconfigured token — gets the
     * same generic 404 so the gate itself is not discoverable.
     */
    public function store(Request $request): JsonResponse
    {
        $limiterKey = 'admin-setup:' . $request->ip();

        if (RateLimiter::tooManyAttempts($limiterKey, 5)) {
            return response()->json([
                'message' => 'Too many attempts. Please try again later.',
            ], 429);
        }

        RateLimiter::hit($limiterKey, 3600);

        if (! $this->setupTokenAccepted($request)) {
            return $this->limitReachedResponse();
        }

        if ($this->adminCount() >= $this->maxAdmins()) {
            return $this->limitReachedResponse();
        }

        if (is_string($request->input('email'))) {
            $request->merge(['email' => strtolower(trim($request->input('email')))]);
        }
        $validated = $request->validate([
            'name' => ['required', 'string', 'min:2', 'max:255'],
            'email' => ['required', 'string', 'email', 'max:255', 'unique:users,email'],
            // max:72 — bcrypt truncates beyond 72 bytes.
            'password' => ['required', 'string', 'min:8', 'max:72'],
            'password_confirmation' => ['required', 'string', 'max:72'],
        ]);

        if ($validated['password'] !== $validated['password_confirmation']) {
            return response()->json([
                'message' => 'The password confirmation does not match.',
                'errors' => [
                    'password_confirmation' => ['The password confirmation does not match.'],
                ],
            ], 422);
        }

        try {
            // Atomic guard against the check-then-create race: two
            // concurrent requests could both pass the count check
            // above. The cache lock serialises bootstrap attempts,
            // and inside it the count is re-checked in a transaction
            // that also row-locks the admin role, so creators on
            // separate pods sharing one database still serialise on
            // Postgres even if their cache stores differ.
            $user = Cache::lock(self::BOOTSTRAP_LOCK, 10)->block(3, function () use ($validated) {
                return DB::transaction(function () use ($validated) {
                    // First account is the superadmin: only
                    // superadmins can grant admin access, so a
                    // plain-admin bootstrap would lock the platform
                    // out of ever creating another admin.
                    $superAdminRole = Role::ensureByName('superadmin', 'Super Administrator');
                    $adminRole = Role::ensureByName('admin', 'Administrator');
                    Role::where('id', $adminRole->id)->lockForUpdate()->first();

                    if ($this->adminCount() >= $this->maxAdmins()) {
                        return null;
                    }

                    $user = User::unguarded(fn () => User::create([
                        'name' => $validated['name'],
                        'email' => $validated['email'],
                        'passwordHash' => Hash::make($validated['password']),
                        'role' => 'admin',
                        'role_id' => $adminRole->id,
                        'emailVerified' => true,
                        'email_verified_at' => now(),
                        'status' => 'active',
                    ]));

                    $user->roles()->syncWithoutDetaching([$adminRole->id, $superAdminRole->id]);

                    return $user;
                });
            });
        } catch (LockTimeoutException) {
            return response()->json([
                'message' => 'Too many attempts. Please try again later.',
            ], 429);
        }

        if ($user === null) {
            return $this->limitReachedResponse();
        }

        return response()->json([
            'message' => 'Administrator account created successfully. You may now sign in.',
            'user' => [
                'id' => $user->id,
                'name' => $user->name,
                'email' => $user->email,
                'role' => $user->role,
            ],
        ], 201);
    }

    /** Distinct users holding any admin/superadmin variant, any source. */
    private function adminCount(): int
    {
        return User::query()
            ->where(function ($query) {
                $query->whereIn('role', self::ADMIN_ROLE_NAMES)
                    ->orWhereHas('roles', fn ($q) => $q->whereIn('roles.name', self::ADMIN_ROLE_NAMES))
                    ->orWhereHas('roleRelation', fn ($q) => $q->whereIn('roles.name', self::ADMIN_ROLE_NAMES));
            })
            ->count();
    }

    private function maxAdmins(): int
    {
        // Canonical home is config/setup.php; config/app.php carried
        // admin_limit historically (the controller used to read a
        // non-existent config('eventiq.admin_limit'), so ADMIN_LIMIT
        // was silently ignored), so honour it as a fallback.
        $limit = config('setup.admin_limit', config('app.admin_limit', 1));

        return max(0, (int) $limit);
    }

    private function setupTokenAccepted(Request $request): bool
    {
        $expected = config('setup.setup_token');
        if (! is_string($expected) || $expected === '') {
            // Audit 2026-12-30 #19: fail closed in EVERY
            // environment. The old non-production exemption let
            // anyone bootstrap a superadmin on an internet-facing
            // staging/dev deployment with no token configured.
            // Operators set ADMIN_SETUP_TOKEN before first setup
            // (the admin-register page asks for it) and rotate /
            // remove it afterwards; the CLI admin:create command
            // remains the no-token recovery path.
            return false;
        }

        $provided = $request->header('X-Admin-Setup-Token') ?? $request->input('setup_token');

        return is_string($provided) && hash_equals($expected, $provided);
    }

    private function limitReachedResponse(): JsonResponse
    {
        return response()->json([
            'message' => 'Maximum administrator accounts reached. The platform allows a maximum of ' . $this->maxAdmins() . ' administrator accounts.',
        ], 404);
    }
}

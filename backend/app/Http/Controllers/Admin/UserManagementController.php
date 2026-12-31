<?php

namespace App\Http\Controllers\Admin;

use App\Http\Controllers\Controller;
use App\Models\AdminRoleRequest;
use App\Models\AuditLog;
use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use App\Features\admin\Support\AdminApprovalService;
use App\Features\admin\Support\AdminGuard;
use App\Features\Compliance\Services\AuditLogService;
use App\Models\AdminApprovalRequest;
use App\Support\LikeSearch;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;

class UserManagementController extends Controller
{
    public function __construct(private AuditLogService $auditLogService) {}

    /**
     * GET /api/admin/users/list
     * Query: ?role=Organizer&search=john&page=1&limit=20
     */
    public function listUsers(Request $request)
    {
        // Middleware (isAdmin) + in-controller re-check — defense in depth
        if (!$request->user() || !$request->user()->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        // Audit search enumeration for forensics (admin searching users) — dual trail:
        // file channel survives DB outage, DB audit enables admin UI forensics.
        if ($request->filled('search')) {
            \Log::channel('audit')->info('admin_users_search', [
                'admin_id' => $request->user()->id,
                'search' => $request->input('search'),
                'ip' => $request->ip(),
            ]);
            // DB trail for compliance review (non-blocking, best-effort)
            try {
                $this->auditLogService->log(
                    'admin_users_search',
                    'user',
                    $request->user()->id,
                    ['search' => $request->input('search'), 'ip' => $request->ip()],
                    $request->user()->id
                );
            } catch (\Throwable $e) {
                // File log already succeeded; DB failure should not block search
            }
        }

        $validator = Validator::make($request->all(), [
            'role' => ['nullable', 'string', 'max:100'],
            'search' => ['nullable', 'string', 'max:255'],
            'page' => ['nullable', 'integer', 'min:1', 'max:100000'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            // PRD 219: direct-permission status + sort filters.
            'permission_status' => ['nullable', 'string', 'in:direct,none'],
            'sort' => ['nullable', 'string', 'in:asc,desc'],
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Invalid parameters', 'errors' => $validator->errors()], 400);
        }

        $validated = $validator->validated();
        // PRD 271: role must be a real role (canonical: superadmin/
        // admin/organizer/attendee/venue_staff + any custom role);
        // an unknown filter is a 400, not a silently-empty list.
        if (! empty($validated['role'])
            && ! Role::whereRaw('LOWER(name) = ?', [strtolower($validated['role'])])->exists()) {
            return response()->json(['message' => 'Invalid parameters', 'errors' => ['role' => ['Unknown role']]], 400);
        }
        $page = (int) ($validated['page'] ?? 1);
        $limit = (int) ($validated['limit'] ?? 20);
        $roleFilter = $validated['role'] ?? null;
        $search = $validated['search'] ?? null;

        try {
            // ESCAPE '!' — ESCAPE '\\' breaks PDO-pgsql placeholder
            // parsing, turning admin search into a Postgres 500.
            $query = User::query()
                ->with(['roles', 'permissions', 'roleRelation'])
                ->when($roleFilter, function ($q) use ($roleFilter) {
                    $roleLower = strtolower($roleFilter);
                    $q->where(function ($qq) use ($roleLower) {
                        $qq->whereRaw('LOWER(role) = ?', [$roleLower])
                            ->orWhereHas('roles', fn($r) => $r->whereRaw('LOWER(name) = ?', [$roleLower]))
                            ->orWhereHas('roleRelation', fn($r) => $r->whereRaw('LOWER(name) = ?', [$roleLower]));
                    });
                })
                ->when($search, function ($q) use ($search) {
                    $q->where(function ($qq) use ($search) {
                        $like = LikeSearch::pattern(strtolower($search));
                        $qq->whereRaw(LikeSearch::clause('LOWER(email)'), [$like])
                            ->orWhereRaw(LikeSearch::clause('LOWER(name)'), [$like]);
                    });
                })
                ->when(($validated['permission_status'] ?? null) === 'direct',
                    fn ($q) => $q->whereHas('permissions'))
                ->when(($validated['permission_status'] ?? null) === 'none',
                    fn ($q) => $q->whereDoesntHave('permissions'))
                ->orderBy('created_at', ($validated['sort'] ?? 'desc') === 'asc' ? 'asc' : 'desc')
                ->orderBy('id', ($validated['sort'] ?? 'desc') === 'asc' ? 'asc' : 'desc');

            $total = (clone $query)->count();
            $users = $query->forPage($page, $limit)->get();

            $mapped = $users->map(function (User $user) {
                // Never expose passwordHash
                $role = null;
                if ($user->relationLoaded('roleRelation') && $user->roleRelation) {
                    $role = ['id' => $user->roleRelation->id, 'name' => $user->roleRelation->name];
                } elseif ($user->relationLoaded('roles') && $user->getRelation('roles')->isNotEmpty()) {
                    $firstRole = $user->getRelation('roles')->first();
                    $role = ['id' => $firstRole->id, 'name' => $firstRole->name];
                } elseif (!empty($user->role)) {
                    $role = ['id' => null, 'name' => $user->role];
                }

                $perms = $user->relationLoaded('permissions') ? $user->getRelation('permissions') : $user->permissions()->get();

                return [
                    'id' => $user->id,
                    'email' => $user->email,
                    'name' => $user->name,
                    'role' => $role,
                    'permissionCount' => $perms->count(),
                    'permissions' => $perms->map(fn ($perm) => [
                        'id' => $perm->id,
                        'name' => $perm->name,
                        'riskLevel' => $perm->riskLevel ?? null,
                    ])->values(),
                    'createdAt' => $user->created_at?->toIso8601String(),
                ];
            });

            return response()->json([
                'users' => $mapped,
                'total' => $total,
                'page' => $page,
                'limit' => $limit,
            ]);
        } catch (\Throwable $e) {
            \Log::error('admin users list failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'Database error'], 500);
        }
    }

    /**
     * POST /api/admin/users/admin-accounts
     * Create an additional administrator account from the authenticated admin panel.
     */
    public function createAdminAccount(Request $request)
    {
        if (!$request->user() || !$request->user()->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }
        // Granting admin is a superadmin power, and maker-checker:
        // the account is created only when a second admin (also a
        // superadmin) approves. The creator-chosen password must be
        // rotated on first use (must_change_password).
        if (!$request->user()->isSuperAdmin()) {
            return response()->json(['message' => 'Only a superadmin can create administrator accounts'], 403);
        }

        if (is_string($request->input('email'))) {
            $request->merge(['email' => strtolower(trim($request->input('email')))]);
        }
        $validated = $request->validate([
            'name' => ['required', 'string', 'min:2', 'max:255'],
            'email' => ['required', 'string', 'email', 'max:255', 'unique:users,email'],
            // max:72 — bcrypt truncates beyond 72 bytes.
            'password' => ['required', 'string', 'min:8', 'max:72', 'confirmed'],
        ]);

        $approval = app(AdminApprovalService::class)->request(
            AdminApprovalRequest::TYPE_ADMIN_ACCOUNT_CREATE,
            $request->user(),
            'user',
            strtolower($validated['email']),
            [
                'name' => $validated['name'],
                'email' => $validated['email'],
                // Hash only — never store the plain password.
                'password_hash' => Hash::make($validated['password']),
            ],
            'Create administrator account',
        );

        return response()->json([
            'message' => 'Administrator account creation requires second admin approval.',
            'requires_second_approval' => true,
            'approval' => $approval->toPublicArray(),
            'user' => [
                'name' => $validated['name'],
                'email' => $validated['email'],
                'role' => 'admin',
            ],
        ], 202);
    }

    /**
     * POST /api/admin/roles/assign
     * Body: { userIds: [uuid], roleId: uuid, reason?: string }
     */
    public function assignRole(Request $request)
    {
        if (!$request->user() || !$request->user()->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        $validator = Validator::make($request->all(), [
            'userIds' => ['required', 'array', 'min:1', 'max:100'],
            'userIds.*' => ['required', 'uuid'],
            'roleId' => ['required', 'integer'],
            'reason' => ['nullable', 'string', 'max:1000'],
            'confirmHighRisk' => ['nullable', 'boolean'],
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Invalid parameters', 'errors' => $validator->errors()], 400);
        }

        $validated = $validator->validated();
        $role = Role::find($validated['roleId']);
        if (!$role) {
            return response()->json(['message' => 'Role not found'], 404);
        }

        $admin = $request->user();
        $userIds = array_values(array_unique($validated['userIds']));
        $reason = $validated['reason'] ?? null;

        // Check all users exist first (404 if any missing)
        $users = User::whereIn('id', $userIds)->get();
        $foundIds = $users->pluck('id')->all();
        $missing = array_diff($userIds, $foundIds);
        if (!empty($missing)) {
            return response()->json(['message' => 'Some users not found', 'missing' => array_values($missing)], 404);
        }

        // Prevent privilege escalation: block ALL self-role mutations, even low-risk.
        // Requires second admin (four-eyes). Previously only demotion was blocked, leaving
        // grant to self (e.g., promote to admin if somehow not admin) and lateral moves open.
        if (in_array($admin->id, $userIds, true)) {
            return response()->json(['message' => 'Cannot modify own role — requires second admin'], 403);
        }

        // Audit 2026-12-30 #18: assigning a custom role carrying
        // high-risk permissions is an indirect grant of them and
        // must meet the direct-grant policy (superadmin + explicit
        // confirmation + recorded reason). Name-based privilege
        // checks alone let a plain admin hand an accomplice
        // audit.view_restricted via a pre-existing custom role.
        $highRisk = $role->highRiskPermissionNames();
        $confirmHighRisk = (bool) ($validated['confirmHighRisk'] ?? false);
        if ($highRisk !== []) {
            if (! $admin->isSuperAdmin()) {
                return response()->json([
                    'message' => 'Only a superadmin can assign a role carrying high-risk permissions',
                    'highRiskPermissions' => $highRisk,
                ], 403);
            }
            if (! $confirmHighRisk || ! $reason || trim($reason) === '') {
                return response()->json([
                    'message' => 'Assigning a role with high-risk permissions requires explicit confirmation and a reason',
                    'highRiskPermissions' => $highRisk,
                    'confirmHighRiskRequired' => true,
                    'reasonRequired' => true,
                ], 400);
            }
        }

        // Privilege grants AND demotions are maker-checker, and
        // only a superadmin may even request them. A plain admin
        // previously could assign a minted 'superadmin' role or
        // demote the last admin directly.
        $grantingPrivilege = $role->isPrivileged();
        $demotingPrivilege = ! $grantingPrivilege
            && $users->contains(fn (User $u) => $u->isAdmin());
        if ($grantingPrivilege || $demotingPrivilege) {
            if (! $admin->isSuperAdmin()) {
                return response()->json([
                    'message' => 'Only a superadmin can grant or remove admin/superadmin access',
                ], 403);
            }
            foreach ($users as $targetUser) {
                if ($demotingPrivilege && $targetUser->isAdmin()
                    && ($error = AdminGuard::lockoutError($targetUser))) {
                    return response()->json(['message' => $error], 422);
                }
            }

            $needsApprovalUsers = $users->filter(
                fn (User $u) => ! $u->hasRoleRaw($role->name) || $u->role !== $role->name
            );
            if ($needsApprovalUsers->isNotEmpty()) {
                $created = [];
                foreach ($needsApprovalUsers as $targetUser) {
                    $req = AdminRoleRequest::firstOrCreate(
                        [
                            'target_user_id' => $targetUser->id,
                            'role_id' => $role->id,
                            'status' => AdminRoleRequest::STATUS_PENDING,
                        ],
                        [
                            'requester_id' => $admin->id,
                            'reason' => $reason,
                        ]
                    );
                    $created[] = $req;
                    $this->auditLogService->log('admin_role_requested', 'user', $targetUser->id, [
                        'role_id' => $role->id,
                        'role_name' => $role->name,
                        'request_id' => $req->id,
                        'reason' => $reason,
                    ], $admin->id);
                }

                return response()->json([
                    'message' => 'Role assignment requires second admin approval',
                    'requires_second_approval' => true,
                    'requests' => collect($created)->map(fn($r) => [
                        'id' => $r->id,
                        'target_user_id' => $r->target_user_id,
                        'status' => $r->status,
                    ]),
                ], 202);
            }

            return response()->json(['updated' => 0, 'message' => 'Role already assigned']);
        }

        try {
            $updated = 0;
            DB::transaction(function () use ($userIds, $role, $admin, $reason, $confirmHighRisk, &$updated) {
                // Row-level locking to prevent concurrent role changes (two admins, same user).
                // Re-assert privilege/self rules on the LOCKED rows: the
                // pre-transaction checks race with a concurrent promotion
                // (target becomes admin, or actor loses admin, in between).
                $freshAdmin = User::whereKey($admin->id)->lockForUpdate()->first();
                if (! $freshAdmin || ! $freshAdmin->isAdmin()) {
                    throw new \RuntimeException('Forbidden — admin access required', 403);
                }
                if (in_array($admin->id, $userIds, true)) {
                    throw new \RuntimeException('Cannot modify own role — requires second admin', 403);
                }
                $users = User::whereIn('id', $userIds)->lockForUpdate()->with(['roles', 'permissions', 'roleRelation'])->get();
                if ($users->count() !== count($userIds)) {
                    throw new \RuntimeException('Some users not found', 404);
                }
                $freshRole = Role::whereKey($role->id)->lockForUpdate()->first();
                if (! $freshRole) {
                    throw new \RuntimeException('Role not found', 404);
                }
                if ($freshRole->isPrivileged()
                    || $users->contains(fn (User $u) => $u->isAdmin())) {
                    // Privileged grant/demotion must go through maker-checker;
                    // never apply it on this direct path, even if the
                    // pre-checks saw a non-privileged state.
                    throw new \RuntimeException('Privileged role changes require second admin approval', 403);
                }
                // Re-assert the high-risk-role policy on locked state
                // (permissions could have been added after pre-check).
                if ($freshRole->highRiskPermissionNames() !== []) {
                    if (! $freshAdmin->isSuperAdmin()) {
                        throw new \RuntimeException('Only a superadmin can assign a role carrying high-risk permissions', 403);
                    }
                    if (! $confirmHighRisk || ! $reason || trim($reason) === '') {
                        throw new \RuntimeException('Assigning a role with high-risk permissions requires explicit confirmation and a reason', 400);
                    }
                }
                foreach ($users as $user) {
                    // Use relation to avoid attribute shadowing
                    $permsRelation = $user->relationLoaded('permissions') ? $user->getRelation('permissions') : $user->permissions()->get();
                    $oldRoleId = $user->role_id ?? $user->roleRelation?->id ?? $user->role ?? null;
                    $oldPermissions = $permsRelation->pluck('name')->toArray();

                    // Update role_id + legacy string (bypass fillable guard for 'role')
                    // 'role' was removed from $fillable to prevent mass-assignment via $request->all()
                    $user->forceFill([
                        'role_id' => $role->id,
                        'role' => $role->name,
                    ])->save();
                    // Enforce single-role invariant: replace all roles with the new one.
                    // Use sync to atomically remove stale pivot rows that would otherwise
                    // accumulate across repeated assignments (e.g., organizer -> moderator
                    // would leave both rows and cause hasRole checks to be ambiguous).
                    $user->roles()->sync([$role->id]);

                    // Invalidate sessions — both custom sessions and Sanctum PATs
                    $user->invalidateAllSessions();
                    if (method_exists($user, 'tokens')) {
                        $user->tokens()->delete();
                    }

                    // Audit log
                    $this->auditLogService->log(
                        'role_assigned',
                        'user',
                        $user->id,
                        [
                            'old_role' => $oldRoleId,
                            'new_role' => $role->id,
                            'old_role_name' => is_string($oldRoleId) && !str_contains($oldRoleId, '-') ? $oldRoleId : ($user->getOriginal('role') ?? $oldRoleId),
                            'old_permissions' => $oldPermissions,
                            'reason' => $reason,
                        ],
                        $admin->id
                    );

                    // Also create a more detailed audit entry with reason
                    // Use metadata for reason
                    $updated++;
                }
            });

            return response()->json([
                'updated' => $updated,
                'message' => "Role assigned to {$updated} users",
            ]);
        } catch (\RuntimeException $e) {
            $code = $e->getCode();
            \Log::warning('admin user management action failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'The request could not be completed.'], $code >= 400 && $code < 600 ? $code : 422);
        } catch (\Throwable $e) {
            \Log::error('admin role assign failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'Database error'], 500);
        }
    }

    /**
     * POST /api/admin/permissions/update
     * Body: { userId: uuid, permissionIds: [id], action: grant|revoke, reason?: string, confirmHighRisk?: bool }
     */
    public function updatePermissions(Request $request)
    {
        if (!$request->user() || !$request->user()->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        $validator = Validator::make($request->all(), [
            'userId' => ['required', 'uuid'],
            'permissionIds' => ['required', 'array', 'min:1', 'max:100'],
            'permissionIds.*' => ['required', 'integer'],
            'action' => ['required', Rule::in(['grant', 'revoke'])],
            'reason' => ['nullable', 'string', 'max:1000'],
            'confirmHighRisk' => ['nullable', 'boolean'],
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Invalid parameters', 'errors' => $validator->errors()], 400);
        }

        $validated = $validator->validated();
        $user = User::find($validated['userId']);
        if (!$user) {
            return response()->json(['message' => 'User not found'], 404);
        }

        $permissionIds = array_values(array_unique(array_map('intval', $validated['permissionIds'])));
        $action = $validated['action'];
        $reason = $validated['reason'] ?? null;
        $confirmHighRisk = (bool) ($validated['confirmHighRisk'] ?? false);
        $admin = $request->user();

        // Validate each permission exists (handle both integer and uuid ids)
        $permissions = Permission::whereIn('id', $permissionIds)->get();
        if ($permissions->count() !== count($permissionIds)) {
            $foundIds = $permissions->pluck('id')->map(fn($v) => (string) $v)->all();
            $missing = array_diff(array_map('strval', $permissionIds), $foundIds);
            return response()->json(['message' => 'Some permissions not found', 'missing' => array_values($missing)], 404);
        }

        // audit.view_restricted widens audit visibility: only a
        // superadmin may grant/revoke it (plain admins previously
        // granted it to themselves/others and became 'superadmin').
        if ($permissions->contains('name', 'audit.view_restricted') && ! $admin->isSuperAdmin()) {
            return response()->json([
                'message' => 'Only a superadmin can grant or revoke audit.view_restricted',
            ], 403);
        }

        // High-risk policy: granting is superadmin-only; any high-risk
        // change needs explicit confirmation AND a recorded reason
        // (a self-attested boolean alone is not a control).
        $highRiskPerms = $permissions->filter(fn($p) => $p->isHighRisk());
        if ($highRiskPerms->isNotEmpty()) {
            // Grant AND revoke: peer role-permission edits gate both
            // directions; a plain admin could strip a superadmin's
            // high-risk permissions with only confirm+reason.
            if (! $admin->isSuperAdmin()) {
                return response()->json([
                    'message' => 'Only a superadmin can grant or revoke high-risk permissions',
                    'highRiskPermissions' => $highRiskPerms->pluck('name'),
                ], 403);
            }
            if (! $confirmHighRisk || ! $reason || trim($reason) === '') {
                return response()->json([
                    'message' => 'High-risk permissions require explicit confirmation and a reason',
                    'highRiskPermissions' => $highRiskPerms->pluck('name'),
                    'confirmHighRiskRequired' => true,
                    'reasonRequired' => true,
                ], 400);
            }
        }

        // Strict: never allow self-modification of ANY permissions, even low/medium with confirmation.
        // Requires second admin (four-eyes). Previously only high-risk was blocked, leaving low-risk
        // like `events.create` → publish arbitrary events as privilege escalation.
        if ($user->id === $admin->id) {
            return response()->json(['message' => 'Cannot modify own permissions — requires second admin'], 403);
        }

        try {
            $updated = 0;
            DB::transaction(function () use ($user, $permissions, $action, $admin, $reason, $confirmHighRisk, &$updated) {
                // Lock actor + target, then re-assert every privilege rule
                // on locked/fresh state (pre-checks race concurrent changes).
                $freshAdmin = User::whereKey($admin->id)->lockForUpdate()->first();
                $freshTarget = User::whereKey($user->id)->lockForUpdate()->first();
                if (! $freshTarget) {
                    throw new \RuntimeException('User not found', 404);
                }
                if (! $freshAdmin || ! $freshAdmin->isAdmin()) {
                    throw new \RuntimeException('Forbidden — admin access required', 403);
                }
                if ($freshTarget->id === $freshAdmin->id) {
                    throw new \RuntimeException('Cannot modify own permissions — requires second admin', 403);
                }
                $freshPerms = Permission::whereIn('id', $permissions->pluck('id'))->lockForUpdate()->get();
                if ($freshPerms->count() !== $permissions->count()) {
                    throw new \RuntimeException('Some permissions not found', 404);
                }
                if ($freshPerms->contains('name', 'audit.view_restricted') && ! $freshAdmin->isSuperAdmin()) {
                    throw new \RuntimeException('Only a superadmin can grant or revoke audit.view_restricted', 403);
                }
                $freshHighRisk = $freshPerms->filter(fn ($perm) => $perm->isHighRisk());
                if ($freshHighRisk->isNotEmpty()) {
                    if (! $freshAdmin->isSuperAdmin()) {
                        throw new \RuntimeException('Only a superadmin can grant or revoke high-risk permissions', 403);
                    }
                    if (! $confirmHighRisk || ! $reason || trim($reason) === '') {
                        throw new \RuntimeException('High-risk permissions require explicit confirmation and a reason', 400);
                    }
                }
                $user->load(['permissions', 'roles']);
                $permsRelation = $user->getRelation('permissions');
                $oldPerms = $permsRelation->pluck('id')->map(fn($v) => (string) $v)->toArray();
                $newIdStrs = $permissions->pluck('id')->map(fn($v) => (string) $v)->toArray();

                if ($action === 'grant') {
                    $user->permissions()->syncWithoutDetaching($permissions->pluck('id'));
                } else {
                    $user->permissions()->detach($permissions->pluck('id'));
                }

                $newPerms = $user->permissions()->pluck('id')->map(fn($v) => (string) $v)->toArray();
                // Calculate actually changed using string-normalized ids for accurate diff
                if ($action === 'grant') {
                    $diff = array_diff($newIdStrs, $oldPerms);
                    $updated = count($diff);
                    if ($updated === 0) {
                        $updated = $permissions->count(); // idempotent — already had perms
                    } else {
                        $updated = count(array_diff($newPerms, $oldPerms));
                    }
                } else {
                    $updated = count(array_intersect($oldPerms, $newIdStrs));
                }

                // Invalidate sessions — both custom sessions and Sanctum PATs
                $user->invalidateAllSessions();
                if (method_exists($user, 'tokens')) {
                    $user->tokens()->delete();
                }

                foreach ($permissions as $perm) {
                    $this->auditLogService->log(
                        $action === 'grant' ? 'permission_granted' : 'permission_revoked',
                        'user',
                        $user->id,
                        [
                            'permission_id' => $perm->id,
                            'permission_name' => $perm->name,
                            'action' => $action,
                            'old_permissions' => $oldPerms,
                            'new_permissions' => $newPerms,
                            'reason' => $reason,
                            'high_risk' => $perm->isHighRisk(),
                        ],
                        $admin->id
                    );
                }
            });

            return response()->json([
                'updated' => $updated,
                'message' => 'Permissions updated',
            ]);
        } catch (\RuntimeException $e) {
            $code = $e->getCode();
            \Log::warning('admin user management action failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'The request could not be completed.'], $code >= 400 && $code < 600 ? $code : 422);
        } catch (\Throwable $e) {
            \Log::error('admin permissions update failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'Database error'], 500);
        }
    }

    /**
     * GET /api/admin/audit-log/list
     * Query: ?targetUserId=uuid&action=role_assigned&page=1&limit=50
     */
    public function auditLogList(Request $request)
    {
        if (!$request->user() || !$request->user()->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        $validator = Validator::make($request->all(), [
            'targetUserId' => ['nullable', 'uuid'],
            'action' => ['nullable', 'string', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1', 'max:100000'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        if ($validator->fails()) {
            return response()->json(['message' => 'Invalid parameters', 'errors' => $validator->errors()], 400);
        }

        $validated = $validator->validated();
        $page = (int) ($validated['page'] ?? 1);
        $limit = (int) ($validated['limit'] ?? 50);
        $targetUserId = $validated['targetUserId'] ?? null;
        $action = $validated['action'] ?? null;

        try {
            $query = AuditLog::query()
                ->visibleTo($request->user())
                ->with(['user:id,name,email'])
                ->when($targetUserId, fn($q) => $q->where('target_id', $targetUserId)->where('target_type', 'user'))
                ->when($action, fn($q) => $q->where('action', $action))
                ->orderByDesc('created_at')->orderByDesc('id');

            $total = (clone $query)->count();
            $logs = $query->forPage($page, $limit)->get();

            // Batch-load target users to avoid N+1 (was User::find per log)
            $targetIds = $logs->filter(fn($l) => $l->target_type === 'user' && $l->target_id)
                ->pluck('target_id')->unique()->values();
            $userMap = User::whereIn('id', $targetIds)->select('id','name','email')->get()->keyBy('id');

            $mapped = $logs->map(function (AuditLog $log) use ($userMap) {
                // Resolve targetUser via pre-loaded map
                $targetUser = null;
                if ($log->target_type === 'user' && $log->target_id) {
                    $target = $userMap->get($log->target_id);
                    if ($target) {
                        $targetUser = ['id' => $target->id, 'name' => $target->name, 'email' => $target->email];
                    } else {
                        // Deleted user — keep id but mark as deleted
                        $targetUser = ['id' => $log->target_id, 'name' => '[deleted]', 'email' => '[deleted]'];
                    }
                }

                $admin = $log->user ? ['id' => $log->user->id, 'name' => $log->user->name, 'email' => $log->user->email] : null;

                // Extract old/new/reason from changed_fields/metadata
                $changed = $log->changed_fields ?? [];
                $metadata = $log->metadata ?? [];
                $oldValue = $changed['old_role'] ?? $changed['old_permissions'] ?? $changed['oldValue'] ?? null;
                $newValue = $changed['new_role'] ?? $changed['new_permissions'] ?? $changed['newValue'] ?? $changed['new_role_name'] ?? null;
                // Fallback to storing permission name
                if ($oldValue === null && isset($changed['permission_name'])) {
                    $oldValue = $changed['action'] === 'grant' ? null : $changed['permission_name'];
                    $newValue = $changed['permission_name'];
                }
                $reason = $changed['reason'] ?? $metadata['reason'] ?? $log->description ?? null;
                // Legacy rows may hold unsanitized payloads; peer
                // audit surfaces sanitize on read.
                $oldValue = \App\Support\AuditSanitizer::sanitizeJsonField($oldValue);
                $newValue = \App\Support\AuditSanitizer::sanitizeJsonField($newValue);
                $reason = is_string($reason) ? \App\Support\AuditSanitizer::sanitizeString($reason) : $reason;

                return [
                    'id' => $log->id,
                    'admin' => $admin,
                    'targetUser' => $targetUser,
                    'action' => $log->action,
                    'oldValue' => $oldValue,
                    'newValue' => $newValue,
                    'reason' => $reason,
                    'createdAt' => $log->created_at?->toIso8601String(),
                ];
            });

            return response()->json([
                'logs' => $mapped,
                'total' => $total,
                'page' => $page,
                'limit' => $limit,
            ]);
        } catch (\Throwable $e) {
            \Log::error('admin audit log list failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'Database error'], 500);
        }
    }

    /**
     * GET /api/admin/roles/requests — list pending admin role requests
     */
    public function listRoleRequests(Request $request)
    {
        if (!$request->user() || !$request->user()->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        $validated = $request->validate([
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1', 'max:100000'],
        ]);
        $requests = AdminRoleRequest::with(['requester:id,name,email', 'targetUser:id,name,email', 'role:id,name'])
            ->where('status', AdminRoleRequest::STATUS_PENDING)
            ->orderByDesc('created_at')
            ->paginate($validated['limit'] ?? 20);

        return response()->json([
            'requests' => $requests->items(),
            'total' => $requests->total(),
            'page' => $requests->currentPage(),
            'limit' => $requests->perPage(),
        ]);
    }

    /**
     * POST /api/admin/roles/requests/{id}/approve — second admin approves
     */
    public function approveRoleRequest(Request $request, string $id)
    {
        if (!$request->user() || !$request->user()->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        $req = AdminRoleRequest::find($id);
        if (!$req) {
            return response()->json(['message' => 'Request not found'], 404);
        }
        if (!$req->isPending()) {
            return response()->json(['message' => 'Request already resolved'], 409);
        }
        if ((string) $req->requester_id === (string) $request->user()->id) {
            return response()->json(['message' => 'Cannot approve own request — requires second admin'], 403);
        }
        if ((string) $req->target_user_id === (string) $request->user()->id) {
            return response()->json(['message' => 'Cannot approve a role change for your own account'], 403);
        }
        // Privilege grants/demotions: checker must be a superadmin.
        $role = Role::find($req->role_id);
        $target = User::find($req->target_user_id);
        if (! $role || ! $target) {
            return response()->json(['message' => 'Role request target no longer exists'], 404);
        }
        if ($role && $target && ($role->isPrivileged() || $target->isAdmin())
            && ! $request->user()->isSuperAdmin()) {
            return response()->json(['message' => 'Only a superadmin can approve admin/superadmin role changes'], 403);
        }
        // Audit 2026-12-30 #18: approving assignment of a role
        // carrying high-risk permissions is likewise superadmin-only.
        if ($role->highRiskPermissionNames() !== [] && ! $request->user()->isSuperAdmin()) {
            return response()->json(['message' => 'Only a superadmin can approve assigning a role carrying high-risk permissions'], 403);
        }

        try {
            DB::transaction(function () use ($req, $request) {
                $locked = AdminRoleRequest::whereKey($req->id)->lockForUpdate()->first();
                if (! $locked) {
                    throw new \RuntimeException('Request not found', 404);
                }
                if (!$locked->isPending()) {
                    throw new \RuntimeException('Already resolved', 409);
                }
                // Re-assert maker-checker rules on locked state.
                $freshApprover = User::whereKey($request->user()->id)->lockForUpdate()->first();
                if (! $freshApprover || ! $freshApprover->isAdmin()) {
                    throw new \RuntimeException('Forbidden — admin access required', 403);
                }
                if ((string) $locked->requester_id === (string) $freshApprover->id
                    || (string) $locked->target_user_id === (string) $freshApprover->id) {
                    throw new \RuntimeException('Cannot approve own request or own role change', 403);
                }

                $target = User::where('id', $locked->target_user_id)->lockForUpdate()->first();
                $role = Role::whereKey($locked->role_id)->lockForUpdate()->first();
                if (! $target || ! $role) {
                    throw new \RuntimeException('Role request target no longer exists', 404);
                }
                if (($role->isPrivileged() || $target->isAdmin())
                    && ! $freshApprover->isSuperAdmin()) {
                    throw new \RuntimeException('Only a superadmin can approve admin/superadmin role changes', 403);
                }
                if ($role->highRiskPermissionNames() !== [] && ! $freshApprover->isSuperAdmin()) {
                    throw new \RuntimeException('Only a superadmin can approve assigning a role carrying high-risk permissions', 403);
                }

                if (! $role->isPrivileged() && $target->isAdmin()
                    && ($error = AdminGuard::lockoutError($target))) {
                    throw new \RuntimeException($error, 422);
                }

                $oldRoleId = $target->role_id ?? $target->role ?? null;
                $wasAdmin = $target->isAdmin();
                $target->forceFill(['role_id' => $role->id, 'role' => $role->name])->save();
                $target->roles()->sync([$role->id]);
                if ($wasAdmin && ! $role->isPrivileged()) {
                    // Demotion must not leave direct high-risk grants
                    // (incl. audit.view_restricted) behind: direct
                    // permissions survive role sync by design.
                    $highRiskIds = $target->permissions()->get()
                        ->filter(fn ($p) => $p->isHighRisk())->pluck('id');
                    if ($highRiskIds->isNotEmpty()) {
                        $target->permissions()->detach($highRiskIds);
                    }
                }
                $target->revokeAllCredentials();

                $locked->update([
                    'status' => AdminRoleRequest::STATUS_APPROVED,
                    'approved_by' => $request->user()->id,
                    'resolved_at' => now(),
                ]);

                $this->auditLogService->log('role_assigned', 'user', $target->id, [
                    'old_role' => $oldRoleId,
                    'new_role' => $role->id,
                    'new_role_name' => $role->name,
                    'request_id' => $locked->id,
                    'approved_by' => $request->user()->id,
                    'requested_by' => $locked->requester_id,
                ], $request->user()->id);
            });

            return response()->json(['message' => 'Role assignment approved', 'request' => $req->fresh()]);
        } catch (\RuntimeException $e) {
            $code = $e->getCode();
            \Log::warning('admin user management action failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'The request could not be completed.'], $code >= 400 && $code < 600 ? $code : 422);
        } catch (\Throwable $e) {
            \Log::error('approve role request failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'Database error'], 500);
        }
    }

    /**
     * POST /api/admin/roles/requests/{id}/reject
     */
    public function rejectRoleRequest(Request $request, string $id)
    {
        if (!$request->user() || !$request->user()->isAdmin()) {
            return response()->json(['message' => 'Forbidden — admin access required'], 403);
        }

        $req = AdminRoleRequest::find($id);
        if (!$req) {
            return response()->json(['message' => 'Request not found'], 404);
        }
        if (!$req->isPending()) {
            return response()->json(['message' => 'Request already resolved'], 409);
        }
        if ((string) $req->requester_id === (string) $request->user()->id) {
            return response()->json(['message' => 'Cannot reject own request — requires second admin'], 403);
        }

        try {
            DB::transaction(function () use ($req, $request) {
                $locked = AdminRoleRequest::whereKey($req->id)->lockForUpdate()->first();
                if (! $locked) {
                    throw new \RuntimeException('Request not found', 404);
                }
                if (! $locked->isPending()) {
                    throw new \RuntimeException('Already resolved', 409);
                }
                $freshAdmin = User::whereKey($request->user()->id)->lockForUpdate()->first();
                if (! $freshAdmin || ! $freshAdmin->isAdmin()) {
                    throw new \RuntimeException('Forbidden — admin access required', 403);
                }
                if ((string) $locked->requester_id === (string) $freshAdmin->id) {
                    throw new \RuntimeException('Cannot reject own request — requires second admin', 403);
                }
                $locked->update([
                    'status' => AdminRoleRequest::STATUS_REJECTED,
                    'approved_by' => $freshAdmin->id,
                    'resolved_at' => now(),
                ]);
                $this->auditLogService->log('admin_role_rejected', 'user', $locked->target_user_id, [
                    'role_id' => $locked->role_id,
                    'request_id' => $locked->id,
                ], $freshAdmin->id);
            });
        } catch (\RuntimeException $e) {
            $code = $e->getCode();
            \Log::warning('admin user management action failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'The request could not be completed.'], $code >= 400 && $code < 600 ? $code : 422);
        }

        return response()->json(['message' => 'Request rejected']);
    }
}

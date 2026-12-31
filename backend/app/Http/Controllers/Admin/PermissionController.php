<?php

namespace App\Http\Controllers\Admin;

use App\Http\Controllers\Controller;
use App\Models\Permission;
use App\Models\PermissionRequest;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use App\Features\Compliance\Services\AuditLogService;
use App\Models\Role;
use Illuminate\Validation\Rule;

class PermissionController extends Controller
{
    /**
     * Access levels a user may self-request. Each maps to a canonical
     * Permission row that is created on first request so the foreign key
     * always resolves.
     */
    private const REQUESTABLE_ACCESS = [
        'admin-access' => 'Requests administrative access to the platform',
        'organizer-access' => 'Requests organizer capabilities for event management',
    ];

    public function __construct(private AuditLogService $auditLogService)
    {
        // Admin-only access for most methods (route middleware)
    }

    public function index(Request $request)
    {
        $validated = $request->validate([
            'limit' => ['nullable', 'integer', 'min:1', 'max:500'],
        ]);

        return response()->json([
            'data' => Permission::orderBy('name')->limit($validated['limit'] ?? 500)->get(),
        ]);
    }

    public function updateRolePermissions(Request $request, $roleId)
    {
        if (! ctype_digit((string) $roleId)) {
            return response()->json(['message' => 'Role not found.'], 404);
        }
        $role = Role::findOrFail($roleId);

        $validated = $request->validate([
            'permissions' => ['required', 'array', 'max:200'],
            'permissions.*' => ['integer', 'exists:permissions,id'],
        ]);

        $actor = $request->user();
        $permissions = Permission::whereIn('id', $validated['permissions'])->get();

        // Privilege boundary (superadmin-only): privileged roles,
        // system roles, and high-risk permissions — granting OR
        // removing them (sync replaces the whole set, so check the
        // outgoing set too). A plain admin previously added
        // audit.view_restricted to a role and widened their access.
        $isHighRisk = fn ($perm) => $perm->isHighRisk()
            || in_array(strtolower((string) $perm->name), ['audit.view_restricted', 'admin-access'], true);
        $touchesHighRisk = $permissions->contains($isHighRisk)
            || $role->permissions()->get()->contains($isHighRisk);
        if (($role->isPrivileged() || $role->isSystemRole || $touchesHighRisk)
            && ! $actor->isSuperAdmin()) {
            return response()->json([
                'message' => 'Only a superadmin can modify privileged or system role permissions, or grant/remove high-risk permissions.',
            ], 403);
        }
        // No self-escalation through a role the actor holds — via
        // the pivot, the primary role_id, or the legacy role name.
        $holdsRole = $actor->roles()->where('roles.id', $role->id)->exists()
            || (string) ($actor->role_id ?? '') === (string) $role->id
            || (string) ($actor->role ?? '') === (string) $role->name;
        if (! $actor->isSuperAdmin() && $holdsRole) {
            return response()->json([
                'message' => 'Cannot modify permissions of a role you hold — requires another admin.',
            ], 403);
        }

        $old = $role->permissions()->pluck('permissions.name')->all();
        $role->permissions()->sync($validated['permissions']);
        $new = $permissions->pluck('name')->all();

        // Permission changes revoke affected users' credentials.
        // Chunked: a role held by many users must not hydrate all
        // of them into memory in one request.
        foreach ($role->users()->pluck('users.id')->chunk(200) as $ids) {
            foreach (User::whereIn('id', $ids)->get() as $user) {
                $user->revokeAllCredentials();
            }
        }

        $this->auditLogService->log('role_permissions_updated', 'role', $role->id, [
            'role_name' => $role->name,
            'old_permissions' => $old,
            'new_permissions' => $new,
        ], $actor->id);

        return response()->json(['message' => 'Role permissions updated successfully.']);
    }

    public function auditLog(Request $request)
    {
        // Real, visibility-scoped audit rows (was a hardcoded []).
        $validated = $request->validate([
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
        ]);
        $logs = \App\Models\AuditLog::query()
            ->visibleTo($request->user())
            ->with('user:id,name')
            ->orderByDesc('created_at')
            ->paginate($validated['limit'] ?? 50);

        // Sanitized resource, not raw models: raw rows exposed
        // ip_address/user_agent/geolocation/request_data verbatim,
        // bypassing the masking every peer audit surface applies.
        return response()->json([
            'data' => collect($logs->items())->map(
                fn ($log) => (new \App\Features\admin\Resources\AuditLogResource($log))->toArray($request)
            )->all(),
            'total' => $logs->total(),
            'page' => $logs->currentPage(),
            'limit' => $logs->perPage(),
        ]);
    }

    public function getPermissionRequests(Request $request)
    {
        $validated = $request->validate([
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
        ]);
        $requests = PermissionRequest::with(['user:id,name,email', 'permission:id,name'])
            ->latest()
            ->paginate($validated['limit'] ?? 50);

        return response()->json([
            'data' => collect($requests->items())->map(fn (PermissionRequest $r) => [
                'id' => $r->id,
                'userId' => $r->userId,
                'user' => $r->user ? ['id' => $r->user->id, 'name' => $r->user->name, 'email' => $r->user->email] : null,
                'permissionId' => $r->permissionId,
                'permission' => $r->permission ? ['id' => $r->permission->id, 'name' => $r->permission->name] : null,
                'reason' => $r->reason,
                'status' => $r->status,
                'approvedBy' => $r->approvedBy,
                'approvalReason' => $r->approvalReason,
                'resolvedAt' => $r->resolvedAt?->toIso8601String(),
                'createdAt' => $r->created_at?->toIso8601String(),
            ])->all(),
            'total' => $requests->total(),
            'page' => $requests->currentPage(),
            'limit' => $requests->perPage(),
        ]);
    }

    public function approvePermissionRequest(Request $httpRequest, PermissionRequest $request)
    {
        return $this->resolveRequest($request, PermissionRequest::STATUS_APPROVED);
    }

    public function rejectPermissionRequest(Request $httpRequest, PermissionRequest $request)
    {
        $validated = $httpRequest->validate([
            'approvalReason' => ['nullable', 'string', 'max:1000'],
        ]);

        return $this->resolveRequest($request, PermissionRequest::STATUS_DENIED, $validated['approvalReason'] ?? null);
    }

    private function resolveRequest(PermissionRequest $request, string $status, ?string $reason = null)
    {
        if (!$request->isPending()) {
            return response()->json([
                'message' => 'This request has already been resolved.',
            ], 409);
        }

        // Approving a high-risk permission (incl. admin-access /
        // audit.view_restricted by name) is superadmin-only, the
        // same policy as direct grants and role-permission edits;
        // a plain admin previously approved admin-access requests.
        if ($status === PermissionRequest::STATUS_APPROVED) {
            $perm = $request->permissionId ? Permission::find($request->permissionId) : null;
            if ($perm && $perm->isHighRisk() && ! auth()->user()?->isSuperAdmin()) {
                return response()->json([
                    'message' => 'Only a superadmin can approve high-risk permission requests.',
                ], 403);
            }
        }

        // Maker-checker: nobody approves/rejects their own request.
        if ((string) $request->userId === (string) auth()->id()) {
            return response()->json([
                'message' => 'Cannot resolve your own permission request — requires another admin.',
            ], 403);
        }

        $resolved = DB::transaction(function () use ($request, $status, $reason) {
            // Single-winner: lock + re-check pending/self on the
            // locked row so concurrent approve+reject cannot leave
            // a grant in place under a 'rejected' status.
            $locked = PermissionRequest::whereKey($request->id)->lockForUpdate()->first();
            if (! $locked || ! $locked->isPending()
                || (string) $locked->userId === (string) auth()->id()) {
                return false;
            }
            $request = $locked;
            $request->update([
                'status' => $status,
                'approvedBy' => auth()->id(),
                'approvalReason' => $reason,
                'resolvedAt' => now(),
            ]);

            if ($status === PermissionRequest::STATUS_APPROVED) {
                // Actually grant the permission (previously approval
                // was a no-op status flip). Note: 'admin-access' is
                // a permission only — it does not make anyone an
                // admin; admin/superadmin come from roles alone.
                $user = User::find($request->userId);
                if ($user && $request->permissionId) {
                    $user->permissions()->syncWithoutDetaching([$request->permissionId]);
                    $user->revokeAllCredentials();
                }
            }

            return true;
        });
        if (! $resolved) {
            return response()->json([
                'message' => 'This request has already been resolved.',
            ], 409);
        }

        $this->auditLogService->log(
            $status === PermissionRequest::STATUS_APPROVED
                ? 'permission_request_approved'
                : 'permission_request_rejected',
            'user',
            $request->userId,
            [
                'permission_request_id' => $request->id,
                'permission_id' => $request->permissionId,
                'reason' => $reason,
            ],
            auth()->id()
        );

        return response()->json([
            'message' => "Permission request {$status}.",
            'data' => $request->fresh()->load(['user:id,name,email', 'permission:id,name']),
        ]);
    }

    /**
     * GET /api/users/me/permissions — the caller's own roles and
     * effective permissions (direct grants + via roles), each tagged
     * with its source. Step 191 UserPermissionsPage.
     */
    public function myPermissions(Request $request)
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }
        $user->refreshRoles();
        $user->load(['permissions', 'roles.permissions', 'roleRelation.permissions']);

        // getRelation(), not ->permissions: Role has a `permissions`
        // array-cast column that shadows the relation property.
        $byId = [];
        foreach ($user->getRelation('roles') as $role) {
            foreach ($role->getRelation('permissions') as $perm) {
                $byId[$perm->id] ??= ['perm' => $perm, 'source' => 'role'];
            }
        }
        if ($user->roleRelation) {
            foreach ($user->roleRelation->getRelation('permissions') as $perm) {
                $byId[$perm->id] ??= ['perm' => $perm, 'source' => 'role'];
            }
        }
        foreach ($user->getRelation('permissions') as $perm) {
            // Direct grant wins the label: it survives a role change.
            $byId[$perm->id] = ['perm' => $perm, 'source' => 'direct'];
        }

        $permissions = collect($byId)->map(fn ($row) => [
            'id' => $row['perm']->id,
            'name' => $row['perm']->name,
            'description' => $row['perm']->description,
            'group' => $row['perm']->group ?? $row['perm']->category ?? 'general',
            'riskLevel' => $row['perm']->riskLevel,
            'source' => $row['source'],
        ])->sortBy('name')->values();

        $roles = $user->getRelation('roles')->pluck('name')->all();
        if ($roles === [] && $user->role) {
            $roles = [$user->role];
        }

        // Step 191: the full permission catalog with a granted flag, so
        // the page can show ungranted permissions grayed out per
        // category instead of only what the user already holds.
        $grantedSources = $permissions->pluck('source', 'id');
        $availablePermissions = Permission::query()->orderBy('name')->get()
            ->map(fn (Permission $perm) => [
                'id' => $perm->id,
                'name' => $perm->name,
                'description' => $perm->description,
                'group' => $perm->group ?? $perm->category ?? 'general',
                'riskLevel' => $perm->riskLevel,
                'granted' => $grantedSources->has($perm->id),
                'source' => $grantedSources->get($perm->id),
            ])->values();

        return response()->json(['data' => [
            'roles' => array_values(array_unique($roles)),
            'permissions' => $permissions,
            'permissionCount' => $permissions->count(),
            'availablePermissions' => $availablePermissions,
        ]]);
    }

    /**
     * GET /api/users/me/permission-requests — only the caller's own
     * access requests, newest first. Step 191 pending-requests list.
     */
    public function myPermissionRequests(Request $request)
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Unauthenticated'], 401);
        }

        $requests = PermissionRequest::where('userId', $user->id)
            ->with('permission:id,name,description')
            ->latest()->limit(50)->get()
            ->map(fn (PermissionRequest $r) => [
                'id' => $r->id,
                'permission' => $r->permission
                    ? ['id' => $r->permission->id, 'name' => $r->permission->name]
                    : null,
                'reason' => $r->reason,
                'status' => $r->status,
                'approvalReason' => $r->approvalReason,
                'resolvedAt' => $r->resolvedAt?->toIso8601String(),
                'createdAt' => $r->created_at?->toIso8601String(),
            ]);

        return response()->json(['data' => $requests]);
    }

    public function submitPermissionRequest(Request $request)
    {
        $validated = $request->validate([
            'requestedPermission' => ['required', 'string', Rule::in(array_keys(self::REQUESTABLE_ACCESS))],
            'reason' => ['required', 'string', 'min:10', 'max:1000'],
        ]);

        try {
            $permission = Permission::firstOrCreate(
                ['name' => $validated['requestedPermission']],
                [
                    'description' => self::REQUESTABLE_ACCESS[$validated['requestedPermission']],
                    'group' => 'access',
                ]
            );
        } catch (\Illuminate\Database\UniqueConstraintViolationException) {
            // Concurrent first request for this access level won the
            // permissions.name unique race; use its row.
            $permission = Permission::where('name', $validated['requestedPermission'])->firstOrFail();
        }

        $duplicate = PermissionRequest::where('userId', $request->user()->id)
            ->where('permissionId', $permission->id)
            ->where('status', PermissionRequest::STATUS_PENDING)
            ->exists();

        if ($duplicate) {
            return response()->json([
                'message' => 'You already have a pending request for this access level. An administrator will review it soon.',
            ], 409);
        }

        $permissionRequest = PermissionRequest::create([
            'userId' => $request->user()->id,
            'permissionId' => $permission->id,
            'reason' => $validated['reason'],
            'status' => PermissionRequest::STATUS_PENDING,
        ]);

        return response()->json([
            'message' => 'Your access request has been submitted for review.',
            'data' => $permissionRequest,
        ], 201);
    }
}

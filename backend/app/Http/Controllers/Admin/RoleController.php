<?php

namespace App\Http\Controllers\Admin;

use App\Features\admin\Support\AdminApprovalService;
use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use App\Models\AdminApprovalRequest;
use App\Models\Role;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

class RoleController extends Controller
{
    public function __construct(private AuditLogService $auditLogService)
    {
    }

    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        // Canonical system roles must exist even where seeders never
        // ran (superadmin was missing from this list in production
        // while users.role='superadmin' still granted access).
        foreach (['superadmin' => 'Super Administrator', 'admin' => 'Administrator',
            'organizer' => 'Organizer', 'attendee' => 'Attendee',
            'venue_staff' => 'Venue door staff (check-in for assigned events)'] as $name => $desc) {
            Role::ensureByName($name, $desc);
        }

        $roles = Role::query()
            ->with('permissions')
            ->orderBy('name')
            ->limit($validated['limit'] ?? 100)
            ->get()
            ->map(function ($role) {
                // Count every representation of holding the role —
                // pivot, users.role_id, legacy users.role string
                // (incl. superadmin spellings) — not just the pivot,
                // which undercounted seeded/legacy admins as 0.
                $names = Role::isSuperAdminName($role->name) ? Role::SUPERADMIN_NAMES : [$role->name];
                $usersCount = User::query()
                    ->where(fn ($q) => $q->whereIn('role', $names)
                        ->orWhere('role_id', $role->id)
                        ->orWhereHas('roles', fn ($r) => $r->where('roles.id', $role->id)))
                    ->count();
                $permissions = $role->getRelation('permissions') ?? collect();
                return [
                    'id' => $role->id,
                    'name' => $role->name,
                    'description' => $role->description,
                    'isSystemRole' => $role->isSystemRole,
                    'permissions' => $permissions->pluck('name'),
                    'users_count' => $usersCount,
                    'created_at' => $role->created_at,
                ];
            });

        return response()->json($roles);
    }

    public function store(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'name' => ['required', 'string', 'max:100', 'unique:roles,name'],
            'description' => ['nullable', 'string', 'max:1000'],
        ]);
        $this->guardReservedName($validated['name']);
        // Unique rule saw the untrimmed name; 'x ' would pass it and
        // then collide with existing 'x' at insert (500).
        if (Role::where('name', trim($validated['name']))->exists()) {
            throw ValidationException::withMessages(['name' => ['The name has already been taken.']]);
        }

        $role = Role::create([
            'name' => trim($validated['name']),
            'description' => $validated['description'] ?? null,
            'isSystemRole' => false,
        ]);

        $this->auditLogService->log('role_created', 'role', $role->id, [
            'role_name' => $role->name,
        ], $request->user()?->id);

        return response()->json([
            'message' => 'Role created successfully.',
            'role' => [
                'id' => $role->id,
                'name' => $role->name,
                'description' => $role->description,
                'isSystemRole' => $role->isSystemRole,
                'permissions' => [],
                'users_count' => 0,
            ],
        ], 201);
    }

    public function show(Role $role): JsonResponse
    {
        $role->load('permissions');
        $role->loadCount('users');

        $permissions = $role->getRelation('permissions') ?? collect();

        return response()->json([
            'id' => $role->id,
            'name' => $role->name,
            'description' => $role->description,
            'isSystemRole' => $role->isSystemRole,
            'permissions' => $permissions->pluck('name'),
            'users_count' => $role->users_count,
            'created_at' => $role->created_at,
        ]);
    }

    public function update(Request $request, Role $role): JsonResponse
    {
        if ($role->isSystemRole || $role->isPrivileged()) {
            return response()->json([
                'message' => 'System roles cannot be modified.',
            ], 403);
        }

        $validated = $request->validate([
            'name' => ['sometimes', 'required', 'string', 'max:100', 'unique:roles,name,' . $role->id],
            'description' => ['nullable', 'string', 'max:1000'],
        ]);
        if (isset($validated['name'])) {
            // Renaming a custom role to 'superadmin' was a mint.
            $this->guardReservedName($validated['name']);
            $validated['name'] = trim($validated['name']);
            if (Role::where('name', $validated['name'])->whereKeyNot($role->id)->exists()) {
                throw ValidationException::withMessages(['name' => ['The name has already been taken.']]);
            }
        }

        $oldName = $role->name;
        $role->update($validated);

        $this->auditLogService->log('role_updated', 'role', $role->id, [
            'old_name' => $oldName,
            'new_name' => $role->name,
        ], $request->user()?->id);

        return response()->json([
            'message' => 'Role updated successfully.',
            'role' => [
                'id' => $role->id,
                'name' => $role->name,
                'description' => $role->description,
                'isSystemRole' => $role->isSystemRole,
            ],
        ]);
    }

    /**
     * Role deletion is destructive (strips access, revokes
     * sessions): maker-checker, 202 pending a second admin.
     */
    public function destroy(Request $request, Role $role): JsonResponse
    {
        if ($role->isSystemRole || $role->isPrivileged()) {
            return response()->json([
                'message' => 'System roles cannot be deleted.',
            ], 403);
        }

        $approval = app(AdminApprovalService::class)->request(
            AdminApprovalRequest::TYPE_ROLE_DELETE,
            $request->user(),
            'role',
            (string) $role->id,
            ['role_name' => $role->name, 'users_count' => $role->users()->count()],
            'Delete role '.$role->name,
        );

        return response()->json([
            'message' => 'Role deletion requires second admin approval.',
            'requires_second_approval' => true,
            'approval' => $approval->toPublicArray(),
        ], 202);
    }

    public function assignRole(Request $request, Role $role): JsonResponse
    {
        if ($role->isSystemRole || $role->isPrivileged()) {
            return response()->json([
                'message' => 'Cannot assign system/privileged roles through this endpoint.',
            ], 403);
        }

        $validated = $request->validate([
            'userId' => ['required', 'uuid', 'exists:users,id'],
            'reason' => ['nullable', 'string', 'max:1000'],
            'confirmHighRisk' => ['nullable', 'boolean'],
        ]);

        $user = User::findOrFail($validated['userId']);
        if ((string) $user->id === (string) $request->user()->id) {
            return response()->json(['message' => 'Cannot modify your own roles — requires second admin'], 403);
        }
        // Plain admins must not add roles to (or revoke the sessions
        // of) admin/superadmin accounts — peer endpoints all gate
        // admin targets behind superadmin.
        if ($user->isAdmin() && ! $request->user()->isSuperAdmin()) {
            return response()->json(['message' => 'Only a superadmin can modify roles of an admin account.'], 403);
        }

        // Audit 2026-12-30 #18: a non-system custom role can carry
        // high-risk permissions; assigning it is an indirect grant
        // and must meet the direct-grant policy (superadmin +
        // explicit confirmation + recorded reason), not slip past
        // on the role merely not being system/privileged by name.
        $highRisk = $role->highRiskPermissionNames();
        if ($highRisk !== []) {
            if (! $request->user()->isSuperAdmin()) {
                return response()->json([
                    'message' => 'Only a superadmin can assign a role carrying high-risk permissions.',
                    'highRiskPermissions' => $highRisk,
                ], 403);
            }
            if (! ($validated['confirmHighRisk'] ?? false) || trim((string) ($validated['reason'] ?? '')) === '') {
                return response()->json([
                    'message' => 'Assigning a role with high-risk permissions requires explicit confirmation and a reason.',
                    'highRiskPermissions' => $highRisk,
                    'confirmHighRiskRequired' => true,
                    'reasonRequired' => true,
                ], 400);
            }
        }

        $user->roles()->syncWithoutDetaching($role->id);
        $user->revokeAllCredentials();

        $this->auditLogService->log('role_assigned', 'user', $user->id, [
            'new_role' => $role->id,
            'new_role_name' => $role->name,
            'high_risk_permissions' => $highRisk,
            'reason' => $validated['reason'] ?? null,
        ], $request->user()?->id);

        return response()->json([
            'message' => 'Role assigned successfully.',
            'role' => $role->name,
            'user' => $user->email,
        ]);
    }

    public function removeRole(Request $request, Role $role): JsonResponse
    {
        if ($role->isSystemRole || $role->isPrivileged()) {
            return response()->json([
                'message' => 'Cannot remove system/privileged role assignments through this endpoint.',
            ], 403);
        }

        $validated = $request->validate([
            'userId' => ['required', 'uuid', 'exists:users,id'],
        ]);

        $user = User::findOrFail($validated['userId']);
        if ((string) $user->id === (string) $request->user()->id) {
            return response()->json(['message' => 'Cannot modify your own roles — requires second admin'], 403);
        }
        if ($user->isAdmin() && ! $request->user()->isSuperAdmin()) {
            return response()->json(['message' => 'Only a superadmin can modify roles of an admin account.'], 403);
        }
        $user->roles()->detach($role->id);
        $user->revokeAllCredentials();

        $this->auditLogService->log('role_assigned', 'user', $user->id, [
            'removed_role' => $role->id,
            'removed_role_name' => $role->name,
        ], $request->user()?->id);

        return response()->json([
            'message' => 'Role removed successfully.',
            'role' => $role->name,
            'user' => $user->email,
        ]);
    }

    private function guardReservedName(string $name): void
    {
        if (Role::isReservedName($name)) {
            throw ValidationException::withMessages([
                'name' => ['This role name is reserved.'],
            ]);
        }
    }
}

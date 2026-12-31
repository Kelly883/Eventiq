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

        $roles = Role::query()
            ->with('permissions')
            ->withCount('users')
            ->orderBy('name')
            ->limit($validated['limit'] ?? 100)
            ->get()
            ->map(function ($role) {
                $permissions = $role->getRelation('permissions') ?? collect();
                return [
                    'id' => $role->id,
                    'name' => $role->name,
                    'description' => $role->description,
                    'isSystemRole' => $role->isSystemRole,
                    'permissions' => $permissions->pluck('name'),
                    'users_count' => $role->users_count,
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

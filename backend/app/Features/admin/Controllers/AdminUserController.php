<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Enums\UserRole;
use App\Features\admin\Enums\UserStatus;
use App\Features\admin\Resources\AdminUserResource;
use App\Features\admin\Support\AdminPagination;
use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use App\Models\Role;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

class AdminUserController extends Controller
{
    public function __construct(private AuditLogService $auditLogService)
    {
    }

    /** GET /api/admin/users — real list (was a stub returning data: []). */
    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'search' => ['nullable', 'string', 'max:255'],
            'role' => ['nullable', 'string', 'max:100'],
            'status' => ['nullable', 'string', 'max:50'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'perPage' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $users = User::query()
            ->with(['roles', 'roleRelation', 'permissions'])
            ->when($validated['search'] ?? null, function ($q, $search) {
                $like = '%'.str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $search).'%';
                $q->where(fn ($sub) => $sub
                    ->whereRaw("email LIKE ? ESCAPE '\\'", [$like])
                    ->orWhereRaw("name LIKE ? ESCAPE '\\'", [$like]));
            })
            ->when($validated['role'] ?? null, function ($q, $role) {
                $q->where(fn ($sub) => $sub
                    ->where('role', $role)
                    ->orWhereHas('roles', fn ($r) => $r->where('name', $role))
                    ->orWhereHas('roleRelation', fn ($r) => $r->where('name', $role)));
            })
            ->when($validated['status'] ?? null, fn ($q, $status) => $q->byStatus($status))
            ->orderByDesc('created_at')->orderByDesc('id')
            ->paginate(AdminPagination::perPage($validated['perPage'] ?? $validated['per_page'] ?? null));

        return AdminPagination::response(
            $users,
            fn (User $user) => (new AdminUserResource($user))->toArray($request)
        );
    }

    /** GET /api/admin/users/{id} */
    public function show(Request $request, string $id): JsonResponse
    {
        $user = User::with(['roles', 'roleRelation', 'permissions'])->findOrFail($id);

        return response()->json(['data' => (new AdminUserResource($user))->toArray($request)]);
    }

    /** PATCH /api/admin/users/{id} — AdminUserUpdate shape. */
    public function update(Request $request, string $id): JsonResponse
    {
        $validated = $request->validate([
            'role' => ['sometimes', Rule::enum(UserRole::class)],
            'status' => ['sometimes', Rule::enum(UserStatus::class)],
            'suspensionReason' => ['sometimes', 'nullable', 'string', 'max:1000'],
            'suspensionDate' => ['sometimes', 'nullable', 'date'],
            'suspendedUntil' => ['sometimes', 'nullable', 'date'],
        ]);

        $user = User::findOrFail($id);
        $actor = $request->user();

        if (($validated['status'] ?? null) === UserStatus::Suspended->value) {
            if ($guard = $this->suspensionGuard($actor, $user)) {
                return $guard;
            }
        }
        if ($user->id === $actor->id && isset($validated['role']) && $validated['role'] !== UserRole::Admin->value) {
            return response()->json(['message' => 'You cannot demote your own admin account.'], 422);
        }

        $old = ['role' => $user->role, 'status' => $user->status];

        DB::transaction(function () use ($user, $validated) {
            $fill = [];
            if (isset($validated['status'])) {
                $fill['status'] = $validated['status'];
                if ($validated['status'] === UserStatus::Active->value) {
                    $fill['suspension_reason'] = null;
                    $fill['suspension_date'] = null;
                    $fill['suspended_by'] = null;
                    $fill['suspended_until'] = null;
                }
            }
            if (array_key_exists('suspensionReason', $validated)) {
                $fill['suspension_reason'] = $validated['suspensionReason'];
            }
            if (array_key_exists('suspensionDate', $validated)) {
                $fill['suspension_date'] = $validated['suspensionDate'];
            }
            if (array_key_exists('suspendedUntil', $validated)) {
                $fill['suspended_until'] = $validated['suspendedUntil'];
            }
            if ($fill) {
                $user->forceFill($fill)->save();
            }

            if (isset($validated['role'])) {
                $role = Role::firstOrCreate(
                    ['name' => $validated['role']],
                    ['description' => ucfirst($validated['role']), 'isSystemRole' => true]
                );
                $user->forceFill(['role' => $role->name, 'role_id' => $role->id])->save();
                $user->roles()->sync([$role->id]);
                $user->invalidateAllSessions();
                $user->tokens()->delete();
            }
        });

        $this->auditLogService->log('admin_user_updated', 'user', $user->id, [
            'old' => $old,
            'new' => ['role' => $user->fresh()->role, 'status' => $user->fresh()->status],
            'changes' => $validated,
        ], $actor->id);

        $user->load(['roles', 'roleRelation', 'permissions']);

        return response()->json(['data' => (new AdminUserResource($user))->toArray($request)]);
    }

    /** POST /api/admin/users/{id}/suspend */
    public function suspend(Request $request, string $id): JsonResponse
    {
        $validated = $request->validate([
            'reason' => ['required', 'string', 'max:1000'],
            'suspendedUntil' => ['nullable', 'date', 'after:now'],
        ]);

        $user = User::findOrFail($id);
        if ($guard = $this->suspensionGuard($request->user(), $user)) {
            return $guard;
        }

        $user->forceFill([
            'status' => UserStatus::Suspended->value,
            'suspension_reason' => $validated['reason'],
            'suspension_date' => now(),
            'suspended_by' => $request->user()->id,
            'suspended_until' => $validated['suspendedUntil'] ?? null,
        ])->save();
        $user->invalidateAllSessions();
        $user->tokens()->delete();

        $this->auditLogService->log('user_suspended', 'user', $user->id, [
            'reason' => $validated['reason'],
            'suspended_until' => $validated['suspendedUntil'] ?? null,
        ], $request->user()->id);

        $user->load(['roles', 'roleRelation', 'permissions']);

        return response()->json(['data' => (new AdminUserResource($user))->toArray($request)]);
    }

    /** POST /api/admin/users/{id}/unsuspend */
    public function unsuspend(Request $request, string $id): JsonResponse
    {
        $user = User::findOrFail($id);

        $user->forceFill([
            'status' => UserStatus::Active->value,
            'suspension_reason' => null,
            'suspension_date' => null,
            'suspended_by' => null,
            'suspended_until' => null,
        ])->save();

        $this->auditLogService->log('user_unsuspended', 'user', $user->id, [], $request->user()->id);

        $user->load(['roles', 'roleRelation', 'permissions']);

        return response()->json(['data' => (new AdminUserResource($user))->toArray($request)]);
    }

    private function suspensionGuard(User $actor, User $target): ?JsonResponse
    {
        if ($target->id === $actor->id) {
            return response()->json(['message' => 'You cannot suspend your own account.'], 422);
        }
        if ($target->isAdmin()) {
            return response()->json(['message' => 'Admin accounts cannot be suspended through this endpoint.'], 422);
        }

        return null;
    }
}

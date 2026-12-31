<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Enums\UserStatus;
use App\Features\admin\Support\AdminGuard;
use App\Features\admin\Resources\AdminUserResource;
use App\Features\admin\Support\AdminPagination;
use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use App\Models\AdminRoleRequest;
use App\Models\Role;
use App\Support\LikeSearch;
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
                $like = LikeSearch::pattern($search);
                $q->where(fn ($sub) => $sub
                    ->whereRaw(LikeSearch::clause('email'), [$like])
                    ->orWhereRaw(LikeSearch::clause('name'), [$like]));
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

        // PII access audit (confidential): who listed/searched users.
        $this->auditLogService->log('admin_users_viewed', 'user', $request->user()->id, [
            'search' => $validated['search'] ?? null,
            'role' => $validated['role'] ?? null,
            'status' => $validated['status'] ?? null,
            'result_count' => $users->total(),
        ], $request->user()->id);

        return AdminPagination::response(
            $users,
            fn (User $user) => (new AdminUserResource($user))->toArray($request)
        );
    }

    /** GET /api/admin/users/{id} */
    public function show(Request $request, string $id): JsonResponse
    {
        $user = User::with(['roles', 'roleRelation', 'permissions'])->findOrFail($id);

        $this->auditLogService->log('admin_user_viewed', 'user', $user->id, [], $request->user()->id);

        return response()->json(['data' => (new AdminUserResource($user))->toArray($request)]);
    }

    /**
     * PATCH /api/admin/users/{id} — AdminUserUpdate shape.
     *
     * Privilege changes are maker-checker: granting admin/superadmin
     * or demoting an admin/superadmin requires a superadmin maker
     * and a second admin checker (AdminRoleRequest, 202). A plain
     * admin can no longer PATCH role=admin into existence. Status
     * changes revoke sessions + tokens immediately.
     */
    public function update(Request $request, string $id): JsonResponse
    {
        $validated = $request->validate([
            'role' => ['sometimes', Rule::in(['admin', 'superadmin', 'organizer', 'attendee', 'venue_staff'])],
            'status' => ['sometimes', Rule::enum(UserStatus::class)],
            'suspensionReason' => ['sometimes', 'nullable', 'string', 'max:1000'],
            'suspensionDate' => ['sometimes', 'nullable', 'date'],
            'suspendedUntil' => ['sometimes', 'nullable', 'date'],
            'reason' => ['sometimes', 'nullable', 'string', 'max:1000'],
            'confirmHighRisk' => ['sometimes', 'boolean'],
        ]);

        $user = User::findOrFail($id);
        $actor = $request->user();

        // Any non-active status (suspended, pending, deleted, ...)
        // revokes credentials and blocks login, so the admin-target
        // guard must apply to all of them — not just 'suspended',
        // or a plain admin can lock out a superadmin via 'pending'.
        if (isset($validated['status'])
            && $validated['status'] !== UserStatus::Active->value
            && $validated['status'] !== ($user->status instanceof UserStatus ? $user->status->value : $user->status)) {
            if ($guard = $this->suspensionGuard($actor, $user)) {
                return $guard;
            }
        }
        if (isset($validated['status']) && $validated['status'] !== UserStatus::Active->value
            && $user->id === $actor->id) {
            return response()->json(['message' => 'You cannot deactivate your own account.'], 422);
        }
        // Reactivation is the mirror of suspension: a plain admin
        // must not resurrect a suspended admin (undoing a
        // superadmin's lockout), and deleted/anonymized accounts
        // never come back through status=active.
        if (isset($validated['status'])
            && $validated['status'] === UserStatus::Active->value
            && ($user->status instanceof UserStatus ? $user->status->value : $user->status) !== UserStatus::Active->value) {
            if ($guard = $this->reactivationGuard($actor, $user)) {
                return $guard;
            }
        }

        // Suspension metadata alone (no status) on an admin target
        // is still an admin-target write: plain admins must not
        // annotate/alter a superadmin's suspension fields.
        if ($user->isAdmin() && ! $actor->isSuperAdmin()
            && (array_key_exists('suspensionReason', $validated)
                || array_key_exists('suspensionDate', $validated)
                || array_key_exists('suspendedUntil', $validated))) {
            return response()->json([
                'message' => 'Only a superadmin can modify suspension fields of an admin account.',
            ], 403);
        }

        $roleChange = isset($validated['role']) && $validated['role'] !== $user->role;
        if ($roleChange) {
            if ($user->id === $actor->id) {
                return response()->json(['message' => 'You cannot change your own role — a second admin must do it.'], 422);
            }

            $grantingPrivilege = Role::isPrivilegedName($validated['role']);
            $demotingPrivilege = $user->isAdmin() && ! $grantingPrivilege;

            // Audit 2026-12-30 #18: even a non-privileged role name
            // (organizer/attendee/venue_staff) can carry high-risk
            // permissions; assigning it is an indirect grant and
            // needs the direct-grant policy.
            if (! $grantingPrivilege) {
                $targetRole = Role::where('name', $validated['role'])->first();
                $highRisk = $targetRole?->highRiskPermissionNames() ?? [];
                if ($highRisk !== []) {
                    if (! $actor->isSuperAdmin()) {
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
            }

            if ($grantingPrivilege || $demotingPrivilege) {
                // The 202 path applies nothing else; a combined
                // status change would be silently dropped while the
                // caller believes both landed.
                if (isset($validated['status'])) {
                    return response()->json([
                        'message' => 'Submit the privileged role change and the status change separately.',
                    ], 422);
                }
                if (! $actor->isSuperAdmin()) {
                    return response()->json([
                        'message' => 'Only a superadmin can grant or remove admin/superadmin access.',
                    ], 403);
                }
                if ($demotingPrivilege && ($error = AdminGuard::lockoutError($user))) {
                    return response()->json(['message' => $error], 422);
                }

                $role = Role::ensureByName($validated['role'], ucfirst($validated['role']));
                $approval = AdminRoleRequest::firstOrCreate(
                    [
                        'target_user_id' => $user->id,
                        'role_id' => $role->id,
                        'status' => AdminRoleRequest::STATUS_PENDING,
                    ],
                    [
                        'requester_id' => $actor->id,
                        'reason' => 'PATCH /admin/users role change to '.$validated['role'],
                    ]
                );
                $this->auditLogService->log('admin_role_requested', 'user', $user->id, [
                    'role_id' => $role->id,
                    'role_name' => $role->name,
                    'request_id' => $approval->id,
                ], $actor->id);

                return response()->json([
                    'message' => 'Role change requires second admin approval',
                    'requires_second_approval' => true,
                    'requests' => [[
                        'id' => $approval->id,
                        'target_user_id' => $user->id,
                        'status' => $approval->status,
                    ]],
                    'data' => (new AdminUserResource($user->load(['roles', 'roleRelation', 'permissions'])))->toArray($request),
                ], 202);
            }
        }

        $old = ['role' => $user->role, 'status' => $user->status];

        DB::transaction(function () use ($user, $validated, $roleChange) {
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

            if ($roleChange) {
                $role = Role::ensureByName($validated['role'], ucfirst($validated['role']));
                $user->forceFill(['role' => $role->name, 'role_id' => $role->id])->save();
                $user->roles()->sync([$role->id]);
            }

            // Any status or role change kills existing credentials:
            // a suspended/demoted account must not keep a live token.
            if (isset($validated['status']) || $roleChange) {
                $user->revokeAllCredentials();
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

        // Bulk unsuspend runs this same path per item.
        if (($user->status instanceof UserStatus ? $user->status->value : $user->status) !== UserStatus::Active->value) {
            if ($guard = $this->reactivationGuard($request->user(), $user)) {
                return $guard;
            }
        }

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

    /**
     * POST /api/admin/users/bulk {action: suspend|unsuspend, ids[], reason?}
     * PRD 211. Each id runs the exact single-user path (guards, session
     * invalidation, per-user audit), so bulk cannot bypass protections
     * the single endpoint enforces. Per-item results are reported;
     * one failure never rolls back or hides the others.
     */
    public function bulk(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'action' => ['required', 'string', 'in:suspend,unsuspend'],
            'ids' => ['required', 'array', 'min:1', 'max:100'],
            'ids.*' => ['string', 'uuid'],
            'reason' => ['nullable', 'string', 'max:1000'],
        ]);
        if ($validated['action'] === 'suspend' && empty(trim((string) ($validated['reason'] ?? '')))) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'reason' => ['A reason is required to suspend users.'],
            ]);
        }

        $results = [];
        foreach (array_unique($validated['ids']) as $id) {
            $sub = Request::create('/', 'POST', ['reason' => $validated['reason'] ?? null]);
            $sub->setUserResolver(fn () => $request->user());
            try {
                $response = $validated['action'] === 'suspend'
                    ? $this->suspend($sub, $id)
                    : $this->unsuspend($sub, $id);
                $payload = $response->getData(true);
                $results[] = [
                    'id' => $id,
                    'ok' => $response->getStatusCode() < 300,
                    'status' => $response->getStatusCode(),
                    'message' => $payload['message'] ?? null,
                ];
            } catch (\Illuminate\Database\Eloquent\ModelNotFoundException) {
                $results[] = ['id' => $id, 'ok' => false, 'status' => 404, 'message' => 'User not found.'];
            } catch (\Illuminate\Validation\ValidationException $e) {
                $results[] = ['id' => $id, 'ok' => false, 'status' => 422,
                    'message' => collect($e->errors())->flatten()->first()];
            }
        }

        $succeeded = collect($results)->where('ok', true)->count();
        $this->auditLogService->log('user_bulk_' . $validated['action'], 'user', $request->user()->id, [
            'ids' => array_column($results, 'id'),
            'succeeded' => $succeeded,
            'failed' => count($results) - $succeeded,
            'reason' => $validated['reason'] ?? null,
        ], $request->user()->id);

        return response()->json([
            'data' => [
                'action' => $validated['action'],
                'succeeded' => $succeeded,
                'failed' => count($results) - $succeeded,
                'results' => $results,
            ],
        ]);
    }

    private function reactivationGuard(User $actor, User $target): ?JsonResponse
    {
        $status = $target->status instanceof UserStatus ? $target->status->value : $target->status;
        if ($status === 'deleted' || ! empty($target->anonymized_at)) {
            return response()->json(['message' => 'Deleted accounts cannot be reactivated.'], 422);
        }
        if ($target->isAdmin() && ! $actor->isSuperAdmin()) {
            return response()->json([
                'message' => 'Only a superadmin can reactivate an admin account.',
            ], 403);
        }

        return null;
    }

    private function suspensionGuard(User $actor, User $target): ?JsonResponse
    {
        if ($target->id === $actor->id) {
            return response()->json(['message' => 'You cannot suspend your own account.'], 422);
        }
        if ($target->isAdmin()) {
            return response()->json(['message' => 'Admin accounts cannot be suspended through this endpoint.'], 422);
        }
        if ($error = AdminGuard::lockoutError($target)) {
            return response()->json(['message' => $error], 422);
        }

        return null;
    }
}

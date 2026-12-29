<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Support\AdminApprovalService;
use App\Features\admin\Support\AdminPagination;
use App\Http\Controllers\Controller;
use App\Models\AdminApprovalRequest;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

/**
 * Maker-checker queue: list pending destructive-action requests
 * and approve/reject them as the second admin. The requester can
 * never approve or reject their own request (enforced in service).
 */
class AdminApprovalController extends Controller
{
    public function __construct(private AdminApprovalService $approvals)
    {
    }

    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'status' => ['nullable', 'in:pending,approved,rejected,expired'],
            'type' => ['nullable', 'string', 'max:50'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'perPage' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $requests = AdminApprovalRequest::query()
            ->with(['requester:id,name,email', 'approver:id,name,email'])
            ->when($validated['status'] ?? 'pending', fn ($q, $status) => $q->where('status', $status))
            ->when($validated['type'] ?? null, fn ($q, $type) => $q->where('type', $type))
            ->orderByDesc('created_at')
            ->paginate(AdminPagination::perPage($validated['perPage'] ?? $validated['per_page'] ?? null));

        return AdminPagination::response($requests, fn (AdminApprovalRequest $r) => array_merge(
            $r->toPublicArray(),
            [
                'requester' => $r->requester ? ['id' => $r->requester->id, 'name' => $r->requester->name, 'email' => $r->requester->email] : null,
                'approver' => $r->approver ? ['id' => $r->approver->id, 'name' => $r->approver->name, 'email' => $r->approver->email] : null,
                'canApprove' => (string) $r->requester_id !== (string) $request->user()->id
                    && (! $r->requiresSuperAdminApprover() || $request->user()->isSuperAdmin()),
            ]
        ));
    }

    public function approve(Request $request, string $id): JsonResponse
    {
        $approval = AdminApprovalRequest::findOrFail($id);

        try {
            $outcome = $this->approvals->approve($approval, $request->user());
        } catch (\RuntimeException $e) {
            Log::warning('admin approval action failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'The approval action could not be completed.'], $this->code($e));
        }

        return response()->json([
            'message' => 'Request approved and executed.',
            'data' => $outcome['approval']->toPublicArray(),
            'result' => $outcome['result'],
        ]);
    }

    public function reject(Request $request, string $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['nullable', 'string', 'max:1000']]);
        $approval = AdminApprovalRequest::findOrFail($id);

        try {
            $rejected = $this->approvals->reject($approval, $request->user(), $validated['reason'] ?? null);
        } catch (\RuntimeException $e) {
            Log::warning('admin approval action failed', ['error' => $e->getMessage()]);
            return response()->json(['message' => 'The approval action could not be completed.'], $this->code($e));
        }

        return response()->json([
            'message' => 'Request rejected.',
            'data' => $rejected->toPublicArray(),
        ]);
    }

    private function code(\RuntimeException $e): int
    {
        $code = $e->getCode();

        return $code >= 400 && $code < 600 ? $code : 422;
    }
}

<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Resources\AuditLogResource;
use App\Features\admin\Support\AdminPagination;
use App\Http\Controllers\Controller;
use App\Models\AuditLog;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class AdminAuditLogController extends Controller
{
    /** GET /api/admin/audit-logs — TS AuditLog shape, standard envelope. */
    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'action' => ['nullable', 'string', 'max:100'],
            'target_type' => ['nullable', 'string', 'max:100'],
            'targetType' => ['nullable', 'string', 'max:100'],
            'target_id' => ['nullable', 'string', 'max:100'],
            'user_id' => ['nullable', 'string', 'max:100'],
            'status' => ['nullable', 'string', 'max:50'],
            'date_from' => ['nullable', 'date'],
            'date_to' => ['nullable', 'date'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'perPage' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $logs = AuditLog::query()
            ->with('user:id,name')
            ->when($validated['action'] ?? null, fn ($q, $action) => $q->byAction($action))
            ->when($validated['targetType'] ?? $validated['target_type'] ?? null,
                fn ($q, $type) => $q->byTargetType($type))
            ->when($validated['target_id'] ?? null, fn ($q, $id) => $q->byTargetId($id))
            ->when($validated['user_id'] ?? null, fn ($q, $id) => $q->forUser($id))
            ->when($validated['status'] ?? null, fn ($q, $status) => $q->byStatus($status))
            ->when($validated['date_from'] ?? null, fn ($q, $from) => $q->where('created_at', '>=', $from))
            ->when($validated['date_to'] ?? null, fn ($q, $to) => $q->where('created_at', '<=', $to))
            ->orderByDesc('created_at')
            ->paginate(AdminPagination::perPage($validated['perPage'] ?? $validated['per_page'] ?? null));

        return AdminPagination::response(
            $logs,
            fn (AuditLog $log) => (new AuditLogResource($log))->toArray($request)
        );
    }
}

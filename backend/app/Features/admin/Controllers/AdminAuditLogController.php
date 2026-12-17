<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Resources\AuditLogResource;
use App\Features\admin\Support\AdminPagination;
use App\Http\Controllers\Controller;
use App\Models\AuditLog;
use App\Support\AuditTargetNameResolver;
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
            'status' => ['nullable', 'in:success,failure,warning,pending'],
            'classification' => ['nullable', 'in:public,internal,confidential,restricted'],
            'search' => ['nullable', 'string', 'max:255'],
            'tag' => ['nullable', 'string', 'max:255'],
            'date_from' => ['nullable', 'date'],
            'date_to' => ['nullable', 'date'],
            'from' => ['nullable', 'date'],
            'to' => ['nullable', 'date'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'perPage' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $logs = AuditLog::query()
            ->visibleTo($request->user())
            ->with('user:id,name')
            ->filter($validated)
            ->orderByDesc('created_at')
            ->paginate(AdminPagination::perPage($validated['perPage'] ?? $validated['per_page'] ?? null));

        AuditTargetNameResolver::fillMissing(collect($logs->items()));

        return AdminPagination::response(
            $logs,
            fn (AuditLog $log) => (new AuditLogResource($log))->toArray($request)
        );
    }
}

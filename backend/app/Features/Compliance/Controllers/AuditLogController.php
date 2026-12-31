<?php

namespace App\Features\Compliance\Controllers;

use App\Features\Compliance\Requests\AuditLogIndexRequest;
use App\Features\Compliance\Resources\AuditLogResource;
use App\Features\Compliance\Services\AuditLogService;
use App\Features\Compliance\Services\ExportService;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;

class AuditLogController extends Controller
{
    private const ALLOWED_TAGS = [
        'reviewed',
        'flagged',
        'resolved',
        'false_positive',
        'needs_investigation',
        'compliance_required',
        'retained',
        // PRD step 158 tags.
        'compliance_review',
        'incident_investigation',
        'data_breach',
    ];

    public function __construct(
        private AuditLogService $auditLogService,
        private ExportService $exportService
    ) {
    }

    private function touchAdminLastUsedAt(Request $request): void
    {
        if ($request->user()?->admin_last_used_at !== null) {
            $request->user()->update(['admin_last_used_at' => now()]);
        }
    }

    private function mapFilters(array $filters): array
    {
        return [
            'action' => $filters['action'] ?? null,
            'target_type' => $filters['targetType'] ?? $filters['target_type'] ?? null,
            'target_id' => $filters['target_id'] ?? $filters['targetId'] ?? null,
            'user_id' => $filters['userId'] ?? $filters['user_id'] ?? null,
            'status' => $filters['status'] ?? null,
            'classification' => $filters['classification'] ?? null,
            'search' => $filters['search'] ?? null,
            'tag' => $filters['tag'] ?? null,
            'from' => $filters['from'] ?? $filters['start_date'] ?? null,
            'to' => $filters['to'] ?? $filters['end_date'] ?? null,
            'sortBy' => $filters['sortBy'] ?? 'createdAt',
            'sortOrder' => $filters['sortOrder'] ?? 'desc',
            'per_page' => $filters['per_page'] ?? 20,
            'format' => $filters['format'] ?? 'json',
            'actions' => $filters['actions'] ?? null,
            'targetTypes' => $filters['targetTypes'] ?? null,
            'statuses' => $filters['statuses'] ?? null,
            'classifications' => $filters['classifications'] ?? null,
        ];
    }

    public function index(AuditLogIndexRequest $request)
    {
        $this->touchAdminLastUsedAt($request);

        $filters = $this->mapFilters($request->validated());
        $viewer = $request->user();
        $results = $this->auditLogService->filter($filters, $viewer);
        $summary = $this->auditLogService->summary($filters, $viewer);
        // Audit-of-audit-view, like show/export already do. Written
        // AFTER the listing/summary queries execute so the listed
        // row does not appear in (or inflate the totals of) its own
        // response; it is visible to the next listing.
        $this->auditLogService->log('compliance.audit_logs.listed', 'audit_log', null, [
            'filters' => $filters,
        ], $viewer?->id);

        return response()->json([
            'data' => collect($results->items())
                ->map(fn ($log) => (new AuditLogResource($log))->listMode()->resolve())
                ->all(),
            'summary' => $summary,
            'meta' => [
                'total' => $results->total(),
                'page' => $results->currentPage(),
                'perPage' => $results->perPage(),
            ],
        ]);
    }

    public function show(Request $request, string $logId)
    {
        $this->touchAdminLastUsedAt($request);

        $log = $this->auditLogService->find($logId, $request->user());

        if (!$log) {
            return response()->json(['message' => 'Audit log not found'], 404);
        }

        $this->auditLogService->log('compliance.audit_logs.viewed', 'audit_log', $logId, [], $request->user()?->id);

        return response()->json([
            'data' => new AuditLogResource($log),
        ]);
    }

    public function summary(AuditLogIndexRequest $request)
    {
        $this->touchAdminLastUsedAt($request);

        $filters = $this->mapFilters($request->validated());
        $summary = $this->auditLogService->summary($filters, $request->user());

        return response()->json($summary);
    }

    public function export(AuditLogIndexRequest $request)
    {
        $this->touchAdminLastUsedAt($request);

        $filters = $this->mapFilters($request->validated());
        $format = $filters['format'] ?? 'json';

        // Same filtered+visibility-scoped query as list/summary
        // (alias canonicalization and classification gating included).
        $query = $this->auditLogService->query($filters, $request->user());

        $this->auditLogService->log('compliance.audit_logs.export', 'audit_log', null, [
            'format' => $format,
            'filters' => $filters,
        ], $request->user()?->id);

        // Streamed + row-capped: never buffers the whole export.
        return $this->exportService->streamExport($query, $format);
    }

    public function bulkTag(Request $request)
    {
        $this->touchAdminLastUsedAt($request);

        $user = $request->user();
        if (!$user || !$user->hasRole('admin')) {
            return response()->json(['message' => 'Forbidden'], 403);
        }

        // No exists: rule — unknown/restricted ids are skipped by the
        // visibility-scoped service instead of leaking existence via
        // a 422 (anti-enumeration, restricted-audit deviation kept).
        $validated = $request->validate([
            'logIds' => ['required', 'array', 'max:100'],
            'logIds.*' => ['uuid'],
            'tag' => ['required', 'string', 'max:255', 'in:' . implode(',', self::ALLOWED_TAGS)],
            'notes' => ['nullable', 'string', 'max:500'],
        ]);

        $updated = $this->auditLogService->bulkTag($validated['logIds'], $validated['tag'], $user);

        $this->auditLogService->log('compliance.audit_logs.bulk_tag', 'audit_log', null, [
            'tag' => $validated['tag'],
            'notes' => $validated['notes'] ?? null,
            'logIds' => $validated['logIds'],
            'updated_count' => $updated,
        ], $user->id);

        return response()->json([
            'updated' => $updated,
            'count' => $updated,
            'tagged' => $updated,
        ]);
    }
}

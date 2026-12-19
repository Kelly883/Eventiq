<?php

namespace App\Features\Compliance\Controllers;

use App\Features\Compliance\Jobs\GenerateComplianceReportJob;
use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Features\Compliance\Requests\GenerateComplianceReportRequest;
use App\Features\Compliance\Services\AuditLogService;
use App\Features\Compliance\Services\ComplianceReportService;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Storage;

class ComplianceReportController extends Controller
{
    public function __construct(private AuditLogService $auditLogService)
    {
    }

    private function touchAdminLastUsedAt(Request $request): void
    {
        if ($request->user()?->admin_last_used_at !== null) {
            $request->user()->update(['admin_last_used_at' => now()]);
        }
    }

    /**
     * GET /api/admin/compliance/reports
     * Real generations (latest first) plus the report definitions
     * that can be generated. Admin-only via route middleware.
     */
    public function index(Request $request)
    {
        $this->touchAdminLastUsedAt($request);

        $perPage = max(1, min(100, (int) $request->query('per_page', 25)));
        $page = ComplianceReportGeneration::query()
            ->latest()
            ->paginate($perPage);

        return response()->json([
            'reports' => collect($page->items())->map(fn (ComplianceReportGeneration $g) => $this->present($g))->all(),
            'definitions' => collect(ComplianceReportService::definitions())
                ->map(fn (array $d, string $code) => [
                    'code' => $code,
                    'report_code' => $code,
                    'name' => $d['name'],
                    'description' => $d['description'],
                ])->values()->all(),
            'meta' => [
                'current_page' => $page->currentPage(),
                'last_page' => $page->lastPage(),
                'per_page' => $page->perPage(),
                'total' => $page->total(),
            ],
        ]);
    }

    public function generate(GenerateComplianceReportRequest $request)
    {
        $this->touchAdminLastUsedAt($request);

        $validated = $request->validated();
        $reportCode = $validated['reportCode'];
        $filters = $validated['filters'] ?? [];

        // Dedupe an identical still-queued request from this admin.
        // Compared in PHP: `where('filters', $array)` against a json
        // column does not reliably match on Postgres.
        $existing = ComplianceReportGeneration::where('report_code', $reportCode)
            ->where('status', 'queued')
            ->where('requested_by', $request->user()?->id)
            ->latest()
            ->get()
            ->first(fn (ComplianceReportGeneration $g) => ($g->filters ?? []) == $filters);

        if ($existing) {
            return response()->json($this->present($existing) + [
                'jobId' => $existing->id,
            ]);
        }

        $generation = ComplianceReportGeneration::create([
            'report_code' => $reportCode,
            'status' => 'queued',
            'requested_by' => $request->user()?->id,
            'filters' => $filters,
        ]);

        GenerateComplianceReportJob::dispatch($generation->id, $reportCode, $filters);

        $this->auditLogService->log('compliance_report.queued', 'compliance_report_generation', $generation->id, [
            'report_code' => $reportCode,
            'filters' => $filters,
        ], $request->user()?->id);

        // With a sync queue the job has already run; report the
        // persisted status, not the stale 'queued'.
        $generation->refresh();

        return response()->json($this->present($generation) + [
            'jobId' => $generation->id,
        ]);
    }

    /**
     * GET /api/admin/compliance/reports/{reportId}/download
     * Streams the generated CSV when ready; JSON status otherwise
     * (queued/processing/failed), so the UI can poll instead of
     * saving JSON as a report file.
     */
    public function download(Request $request, string $reportId)
    {
        $this->touchAdminLastUsedAt($request);

        $report = ComplianceReportGeneration::findOrFail($reportId);

        if ($report->status !== 'ready' || ! $report->result_location
            || ! Storage::disk('local')->exists($report->result_location)) {
            return response()->json($this->present($report), $report->status === 'failed' ? 409 : 200);
        }

        $this->auditLogService->log('compliance_report.downloaded', 'compliance_report_generation', $report->id, [
            'report_code' => $report->report_code,
        ], $request->user()?->id);

        return Storage::disk('local')->download(
            $report->result_location,
            'compliance-report-' . $report->report_code . '-' . $report->id . '.csv',
            ['Content-Type' => 'text/csv; charset=utf-8']
        );
    }

    public function checklist(Request $request)
    {
        $this->touchAdminLastUsedAt($request);

        return response()->json([
            'checklist' => [],
        ]);
    }

    private function present(ComplianceReportGeneration $generation): array
    {
        $definitions = ComplianceReportService::definitions();

        return [
            'id' => $generation->id,
            'code' => $generation->report_code,
            'report_code' => $generation->report_code,
            'name' => $definitions[$generation->report_code]['name'] ?? $generation->report_code,
            'status' => $generation->status,
            'requested_by' => $generation->requested_by,
            'filters' => $generation->filters ?? [],
            'downloadable' => $generation->status === 'ready' && ! empty($generation->result_location),
            'error_message' => $generation->error_message,
            'created_at' => $generation->created_at?->toIso8601String(),
            'updated_at' => $generation->updated_at?->toIso8601String(),
        ];
    }
}

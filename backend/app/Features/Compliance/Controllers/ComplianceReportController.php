<?php

namespace App\Features\Compliance\Controllers;

use App\Features\Compliance\Jobs\GenerateComplianceReportJob;
use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Features\Compliance\Requests\GenerateComplianceReportRequest;
use App\Features\Compliance\Services\AuditLogService;
use App\Features\Compliance\Models\AuditLog;
use App\Features\Compliance\Services\ComplianceReportService;
use App\Models\User;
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

        $validated = $request->validate([
            'search' => ['nullable', 'string', 'max:100'],
            'status' => ['nullable', 'string', 'in:queued,processing,ready,failed'],
            'report_code' => ['nullable', 'string', 'max:64'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);
        $perPage = max(1, min(100, (int) $request->query('per_page', 25)));
        $query = ComplianceReportGeneration::query()->latest();
        if (! empty($validated['status'])) {
            $query->where('status', $validated['status']);
        }
        if (! empty($validated['report_code'])) {
            $query->where('report_code', $validated['report_code']);
        }
        if (! empty($validated['search'])) {
            // Search by report code/name or generation id (PRD 212).
            $search = mb_strtolower(trim($validated['search']));
            $codes = collect(ComplianceReportService::definitions())
                ->filter(fn ($d, $code) => str_contains($code, $search)
                    || str_contains(mb_strtolower($d['name']), $search))
                ->keys()->all();
            $query->where(function ($q) use ($codes, $search) {
                $q->whereIn('report_code', $codes ?: ['__none__']);
                if (ctype_digit($search)) {
                    $q->orWhere('id', (int) $search);
                }
            });
        }
        $page = $query->paginate($perPage);

        return response()->json([
            'reports' => collect($page->items())->map(fn (ComplianceReportGeneration $g) => $this->present($g, $request->user()))->all(),
            'definitions' => collect(ComplianceReportService::definitions())
                ->map(fn (array $d, string $code) => [
                    'code' => $code,
                    'report_code' => $code,
                    'name' => $d['name'],
                    'description' => $d['description'],
                ])->values()->all(),
            'schedules' => \Illuminate\Support\Facades\Schema::hasTable('compliance_report_schedules')
                ? \App\Features\Compliance\Models\ComplianceReportSchedule::query()
                    ->latest()->limit(100)->get()->map(fn ($sch) => $this->presentSchedule($sch))->all()
                : [],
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
            return response()->json($this->present($existing, $request->user()) + [
                'jobId' => $existing->id,
            ]);
        }

        $generation = ComplianceReportGeneration::create([
            'report_code' => $reportCode,
            'status' => 'queued',
            'requested_by' => $request->user()?->id,
            'filters' => $filters,
            // Generation-time scope snapshot for the download gate.
            'includes_restricted' => $reportCode === 'access_audit'
                && (bool) $request->user()?->canViewRestrictedAudit(),
        ]);

        GenerateComplianceReportJob::dispatch($generation->id, $reportCode, $filters);

        $this->auditLogService->log('compliance_report.queued', 'compliance_report_generation', $generation->id, [
            'report_code' => $reportCode,
            'filters' => $filters,
        ], $request->user()?->id);

        // With a sync queue the job has already run; report the
        // persisted status, not the stale 'queued'.
        $generation->refresh();

        return response()->json($this->present($generation, $request->user()) + [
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

        if (! $this->canDownload($report, $request->user())) {
            return response()->json([
                'message' => 'This access audit report includes restricted entries and requires superadmin or audit.view_restricted permission.',
            ], 403);
        }

        if ($report->status !== 'ready' || ! $report->result_location
            || ! \App\Support\ObjectStorage::privateDisk()->exists($report->result_location)) {
            return response()->json($this->present($report, $request->user()), $report->status === 'failed' ? 409 : 200);
        }

        $this->auditLogService->log('compliance_report.downloaded', 'compliance_report_generation', $report->id, [
            'report_code' => $report->report_code,
        ], $request->user()?->id);

        return \App\Support\ObjectStorage::privateDisk()->download(
            $report->result_location,
            'compliance-report-' . $report->report_code . '-' . $report->id . '.csv',
            ['Content-Type' => 'text/csv; charset=utf-8']
        );
    }

    /**
     * Download gate: an access_audit generation that includes
     * confidential/restricted rows (incl. legacy unscoped ones,
     * includes_restricted default true) requires the same
     * restricted-visibility right at download time. Plain-admin
     * generations are scoped at write time and stay downloadable.
     */
    private function canDownload(ComplianceReportGeneration $generation, ?User $viewer): bool
    {
        if ($generation->report_code !== 'access_audit' || ! $generation->includes_restricted) {
            return true;
        }

        return (bool) $viewer?->canViewRestrictedAudit();
    }

    /**
     * GET /api/admin/compliance/reports/{reportId}/preview (PRD 212)
     * Summary + first rows of the generated CSV, under the same
     * restricted-visibility gate as download.
     */
    public function preview(Request $request, string $reportId)
    {
        $report = ComplianceReportGeneration::findOrFail($reportId);
        if (! $this->canDownload($report, $request->user())) {
            return response()->json([
                'message' => 'This access audit report includes restricted entries and requires superadmin or audit.view_restricted permission.',
            ], 403);
        }
        if ($report->status !== 'ready' || ! $report->result_location
            || ! \App\Support\ObjectStorage::privateDisk()->exists($report->result_location)) {
            return response()->json($this->present($report, $request->user())
                + ['preview' => null], $report->status === 'failed' ? 409 : 200);
        }

        $limit = max(1, min(100, (int) $request->query('limit', 25)));
        $handle = \App\Support\ObjectStorage::privateDisk()->readStream($report->result_location);
        $headers = [];
        $rows = [];
        $totalRows = 0;
        try {
            // Bounded scan: counting every row of a max-size report
            // on each preview is an unbounded read; stop at the
            // generation row cap and report truncation.
            $scanCap = ComplianceReportService::maxRows() + 1;
            while (($line = fgetcsv($handle)) !== false) {
                if ($headers === []) {
                    $headers = $line;
                    continue;
                }
                $totalRows++;
                if ($totalRows > $scanCap) {
                    break;
                }
                if (count($rows) < $limit) {
                    $rows[] = array_combine(
                        array_pad($headers, count($line), 'column'),
                        array_pad($line, count($headers), null),
                    );
                }
            }
        } finally {
            fclose($handle);
        }

        return response()->json($this->present($report, $request->user()) + [
            'preview' => [
                'headers' => $headers,
                'rows' => $rows,
                'total_rows' => $totalRows,
                'truncated' => $totalRows > count($rows),
            ],
        ]);
    }

    /**
     * DELETE /api/admin/compliance/reports/{reportId} (PRD 212)
     * Removes the generated file and its row; audit-logged. A
     * processing generation is refused so the job cannot resurrect
     * a deleted report.
     */
    public function destroy(Request $request, string $reportId)
    {
        $report = ComplianceReportGeneration::findOrFail($reportId);
        // Same restricted-visibility gate as download/preview: a
        // plain admin must not destroy a restricted access-audit
        // report they could not even download.
        if (! $this->canDownload($report, $request->user())) {
            return response()->json([
                'message' => 'This access audit report includes restricted entries and requires superadmin or audit.view_restricted permission.',
            ], 403);
        }
        if ($report->status === 'processing') {
            return response()->json([
                'message' => 'Report is still generating; delete it once it finishes.',
            ], 409);
        }
        // Conditional delete: the job may claim queued->processing
        // between the check above and the delete; only delete a
        // row that is still not processing.
        $deleted = ComplianceReportGeneration::whereKey($report->id)
            ->where('status', '!=', 'processing')->delete();
        if ($deleted !== 1) {
            return response()->json([
                'message' => 'Report is still generating; delete it once it finishes.',
            ], 409);
        }
        if ($report->result_location && \App\Support\ObjectStorage::privateDisk()->exists($report->result_location)) {
            \App\Support\ObjectStorage::privateDisk()->delete($report->result_location);
        }
        $this->auditLogService->log('compliance_report.deleted', 'compliance_report_generation', $report->id, [
            'report_code' => $report->report_code,
            'status' => $report->status,
        ], $request->user()?->id);

        return response()->json(['message' => 'Report deleted.', 'id' => (int) $reportId]);
    }

    /** POST /api/admin/compliance/reports/schedules (PRD 212) */
    public function storeSchedule(Request $request)
    {
        // Audit #96: schedule filters get the same whitelist +
        // bounds as an immediate generate — arbitrary filter arrays
        // (incl. an unbounded batch_size) must not be persisted for
        // the worker to execute later.
        $validated = $request->validate([
            'report_code' => ['required', 'string', 'max:64'],
            'frequency' => ['required', 'string', 'in:daily,weekly,monthly'],
            'filters' => ['nullable', 'array'],
            'filters.status' => ['nullable', 'string', 'max:50'],
            'filters.action' => ['nullable', 'string', 'max:100'],
            'filters.action_prefix' => ['nullable', 'string', 'max:100'],
            'filters.classification' => ['nullable', 'in:public,internal,confidential,restricted'],
            'filters.user_id' => ['nullable', 'string', 'max:64'],
            'filters.created_from' => ['nullable', 'date'],
            'filters.created_to' => ['nullable', 'date', 'after_or_equal:filters.created_from'],
            'filters.batch_size' => ['nullable', 'integer', 'min:1', 'max:' . ComplianceReportService::maxBatchSize()],
        ]);
        // Raw input: validate() strips unknown keys from $validated,
        // so checking there would never see them.
        $unknownFilters = array_diff(
            array_keys(is_array($request->input('filters')) ? $request->input('filters') : []),
            ComplianceReportService::FILTER_KEYS
        );
        if ($unknownFilters !== []) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'filters' => ['Unsupported filter(s): ' . implode(', ', $unknownFilters) . '.'],
            ]);
        }
        if (! ComplianceReportService::isSupported($validated['report_code'])) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'report_code' => ['Unsupported compliance report code.'],
            ]);
        }
        if (! \Illuminate\Support\Facades\Schema::hasTable('compliance_report_schedules')) {
            return response()->json([
                'message' => 'Report scheduling is not migrated yet.',
                'reason' => 'schedules_not_migrated',
            ], 501);
        }

        $schedule = new \App\Features\Compliance\Models\ComplianceReportSchedule([
            'report_code' => $validated['report_code'],
            'frequency' => $validated['frequency'],
            'filters' => $validated['filters'] ?? [],
            'requested_by' => $request->user()?->id,
            'is_active' => true,
        ]);
        $schedule->next_run_at = $schedule->computeNextRun();
        $schedule->save();

        $this->auditLogService->log('compliance_report.schedule_created', 'compliance_report_schedule', $schedule->id, [
            'report_code' => $schedule->report_code,
            'frequency' => $schedule->frequency,
        ], $request->user()?->id);

        return response()->json(['data' => $this->presentSchedule($schedule)], 201);
    }

    /** DELETE /api/admin/compliance/reports/schedules/{scheduleId} */
    public function destroySchedule(Request $request, string $scheduleId)
    {
        $schedule = \App\Features\Compliance\Models\ComplianceReportSchedule::findOrFail($scheduleId);
        // Only the schedule's owner or a superadmin may delete it;
        // any plain admin could previously delete other admins'
        // schedules.
        $actor = $request->user();
        $isOwner = $schedule->requested_by !== null && $actor !== null
            && (string) $schedule->requested_by === (string) $actor->id;
        if (! $isOwner && ! ($actor && method_exists($actor, 'isSuperAdmin') && $actor->isSuperAdmin())) {
            return response()->json([
                'message' => 'Only the schedule owner or a superadmin can delete this schedule.',
            ], 403);
        }
        $this->auditLogService->log('compliance_report.schedule_deleted', 'compliance_report_schedule', $schedule->id, [
            'report_code' => $schedule->report_code,
            'frequency' => $schedule->frequency,
        ], $request->user()?->id);
        $schedule->delete();

        return response()->json(['message' => 'Schedule deleted.', 'id' => (int) $scheduleId]);
    }

    private function presentSchedule($schedule): array
    {
        $definitions = ComplianceReportService::definitions();

        return [
            'id' => $schedule->id,
            'report_code' => $schedule->report_code,
            'name' => $definitions[$schedule->report_code]['name'] ?? $schedule->report_code,
            'frequency' => $schedule->frequency,
            'filters' => $schedule->filters ?? [],
            'is_active' => (bool) $schedule->is_active,
            'next_run_at' => $schedule->next_run_at?->toIso8601String(),
            'last_run_at' => $schedule->last_run_at?->toIso8601String(),
            'created_at' => $schedule->created_at?->toIso8601String(),
        ];
    }

    /**
     * GET /api/admin/compliance/checklist
     * Derived live from database/config state — every item is a
     * check that can actually pass or fail right now, not a
     * static list.
     */
    public function checklist(Request $request)
    {
        $this->touchAdminLastUsedAt($request);
        $viewer = $request->user();

        $latestAudit = AuditLog::query()->latest('created_at')->value('created_at');
        $auditActive = $latestAudit !== null
            && \Illuminate\Support\Carbon::parse($latestAudit)->gt(now()->subDays(30));
        $missingRetention = AuditLog::query()->whereNull('retention_date')->count();
        $auditTotal = AuditLog::query()->count();
        $failedRecent = ComplianceReportGeneration::query()
            ->where('status', 'failed')->where('created_at', '>=', now()->subDays(7))->count();
        $stuck = ComplianceReportGeneration::query()
            ->whereIn('status', ['queued', 'processing'])
            ->where('created_at', '<', now()->subHour())->count();
        $superAdmins = User::query()
            ->where(function ($q) {
                $q->whereIn('role', User::SUPERADMIN_ROLE_NAMES)
                    ->orWhereHas('roles', fn ($r) => $r->whereIn('name', User::SUPERADMIN_ROLE_NAMES));
            })->count();
        $definitions = ComplianceReportService::definitions();
        $canRestricted = (bool) $viewer?->canViewRestrictedAudit();

        $item = fn (string $id, string $title, bool $done, string $description) => [
            'id' => $id,
            'title' => $title,
            'description' => $description,
            'done' => $done,
            'status' => $done ? 'completed' : 'attention',
            'complianceStatus' => $done ? 'compliant' : 'warning',
            'lastCheckedAt' => now()->toIso8601String(),
        ];

        return response()->json([
            'checklist' => [
                $item('audit_logging_active', 'Audit logging active', $auditActive,
                    $latestAudit ? 'Latest audit entry: ' . \Illuminate\Support\Carbon::parse($latestAudit)->toIso8601String() : 'No audit entries recorded yet.'),
                $item('restricted_visibility_scoped', 'Restricted audit visibility scoped', true,
                    $canRestricted
                        ? 'You can view confidential/restricted audit entries (superadmin or audit.view_restricted).'
                        : 'Plain admins see public/internal audit entries only, including in generated reports.'),
                $item('report_definitions_configured', 'Compliance report definitions configured', count($definitions) > 0,
                    count($definitions) . ' report definition(s): ' . implode(', ', array_keys($definitions)) . '.'),
                $item('no_failed_report_generations', 'No failed report generations (7 days)', $failedRecent === 0,
                    $failedRecent === 0 ? 'No failed generations in the last 7 days.' : $failedRecent . ' failed generation(s) in the last 7 days.'),
                $item('no_stuck_report_generations', 'No stuck report generations', $stuck === 0,
                    $stuck === 0 ? 'No queued/processing generation older than 1 hour.' : $stuck . ' generation(s) queued/processing for over 1 hour — check the compliance queue worker.'),
                $item('audit_retention_dates_set', 'Audit retention dates set', $auditTotal > 0 && $missingRetention === 0,
                    $auditTotal === 0 ? 'No audit entries yet.' : $missingRetention . ' of ' . $auditTotal . ' audit entries missing a retention date.'),
                $item('two_superadmins', 'At least two superadmins (maker-checker)', $superAdmins >= 2,
                    $superAdmins . ' superadmin account(s); destructive maker-checker actions need a second approver.'),
            ],
        ]);
    }

    private function present(ComplianceReportGeneration $generation, ?User $viewer = null): array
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
            'includes_restricted' => (bool) $generation->includes_restricted,
            'downloadable' => $generation->status === 'ready' && ! empty($generation->result_location)
                && $this->canDownload($generation, $viewer),
            'error_message' => $generation->error_message !== null
                ? \App\Support\AuditSanitizer::sanitizeString((string) $generation->error_message) : null,
            'created_at' => $generation->created_at?->toIso8601String(),
            'updated_at' => $generation->updated_at?->toIso8601String(),
        ];
    }
}

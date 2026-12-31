<?php

namespace App\Features\Compliance\Services;

use App\Features\Compliance\Enums\AuditLogAction;
use App\Features\Compliance\Enums\AuditLogStatus;
use App\Features\Compliance\Enums\AuditLogTargetType;
use App\Features\Compliance\Enums\ComplianceClassification;
use App\Features\Compliance\Models\AuditLog;
use App\Features\Compliance\Models\AuditLogTag;
use App\Models\User;
use App\Support\AuditClassification;
use App\Support\AuditTargetNameResolver;
use Carbon\Carbon;
use Illuminate\Pagination\LengthAwarePaginator;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

class AuditLogService
{
    /**
     * Write an audit row. Payloads are redacted + capped at write time
     * by the model (AuditSanitizer) — stored values are irreversibly
     * sanitized. $userId defaults to the authenticated user; pass an
     * explicit id only from trusted code, or leave null in jobs for
     * system actions. $status/$classification are validated against
     * their enums (invalid values fall back and log loudly).
     */
    public function log(
        string $action,
        string $targetType,
        $targetId,
        array $changes = [],
        $userId = null,
        ?string $requestId = null,
        ?string $status = null,
        ?string $classification = null,
        ?string $description = null,
    ): ?AuditLog {
        if (! config('audit.enabled', true)) {
            return null;
        }

        $userId ??= auth()->id() ?? request()?->user()?->id;

        $requestId ??= request()?->attributes->get('request_id')
            ?? request()?->headers->get('X-Request-Id')
            ?? (string) Str::uuid();

        $statusValue = $status !== null && AuditLogStatus::tryFrom($status) !== null
            ? $status
            : 'success';
        if ($status !== null && $statusValue !== $status) {
            Log::channel('audit')->error('audit_log_invalid_status', ['status' => $status, 'action' => $action]);
        }

        // Classification is derived from the action (privilege,
        // purge, export, PII, money decisions); an explicit value
        // may only raise it, never lower it below the derived level.
        $canonicalForClassification = AuditLogAction::normalize($action)?->value ?? $action;
        $classificationValue = AuditClassification::resolve($canonicalForClassification, $classification);
        if ($classification !== null && ComplianceClassification::tryFrom($classification) === null) {
            Log::channel('audit')->error('audit_log_invalid_classification', [
                'classification' => $classification,
                'action' => $action,
            ]);
        }

        $sessionId = request()?->attributes->get('session_id');
        $metadata = [
            'requestId' => $requestId,
            // Never store/log the raw session id.
            'sessionIdHash' => $sessionId ? substr(hash('sha256', (string) $sessionId), 0, 16) : null,
            'correlationId' => request()?->attributes->get('correlation_id'),
            'duration_ms' => null,
            'dataSize_bytes' => null,
            'tags' => [],
        ];

        // File channel gets identifiers only — no changes, IP, or UA.
        Log::channel('audit')->info($action, [
            'target_type' => $targetType,
            'target_id' => $targetId,
            'user_id' => $userId,
            'request_id' => $requestId,
            'status' => $statusValue,
            'classification' => $classificationValue,
        ]);

        // Canonicalize aliases (refund.approved -> refund_approved, ...).
        // Unregistered actions/targets still persist verbatim (tolerant
        // cast) but are logged loudly so they get registered in the enum
        // instead of silently vanishing as they did before.
        $canonicalAction = AuditLogAction::normalize($action);
        if ($canonicalAction === null) {
            Log::channel('audit')->error('audit_log_unregistered_action', [
                'action' => $action,
                'target_type' => $targetType,
                'target_id' => $targetId,
            ]);
        }
        $canonicalTarget = AuditLogTargetType::normalize($targetType);
        if ($canonicalTarget === null) {
            Log::channel('audit')->error('audit_log_unregistered_target_type', [
                'action' => $action,
                'target_type' => $targetType,
                'target_id' => $targetId,
            ]);
        }

        try {
            $attributes = [
                'action' => $canonicalAction?->value ?? $action,
                'target_type' => $canonicalTarget?->value ?? $targetType,
                'target_id' => $targetId !== null ? (string) $targetId : null,
                'changed_fields' => $changes,
                'user_id' => $userId,
                'ip_address' => request()?->ip(),
                'source' => $this->detectSource(),
                'user_agent' => request()?->userAgent(),
                'status' => $statusValue,
                'compliance_classification' => $classificationValue,
                'retention_date' => now()->addYears(7),
                'metadata' => $metadata,
            ];
            // Omit when null: some hand-built/legacy schemas lack the
            // column, and an explicit null would fail the insert.
            if ($description !== null) {
                $attributes['description'] = $description;
            }

            // Savepoint-wrapped: an audit write failure inside a
            // caller's transaction must not poison it (25P02 on
            // every later statement); rollback to the savepoint
            // keeps the outer transaction usable.
            return \Illuminate\Support\Facades\DB::transaction(
                fn () => AuditLog::create($attributes)
            );
        } catch (\Throwable $e) {
            Log::channel('audit')->error('audit_log_db_write_failed', [
                'error' => $e->getMessage(),
                'class' => get_class($e),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                'sql' => $e instanceof \Illuminate\Database\QueryException
                    ? $e->getSql() : null,
            ]);

            return null;
        }
    }

    private function detectSource(): string
    {
        if (app()->runningInConsole()) {
            return 'cli';
        }

        if (request()?->expectsJson() || request()?->is('api/*')) {
            return 'api';
        }

        return 'web';
    }

    /**
     * Base filtered query shared by list, summary, and export so the
     * three can never diverge (alias canonicalization, search,
     * classification visibility included).
     */
    public function query(array $filters, ?User $viewer = null)
    {
        return AuditLog::query()
            ->visibleTo($viewer)
            ->filter($filters);
    }

    public function filter(array $filters, ?User $viewer = null): LengthAwarePaginator
    {
        $sortBy = $filters['sortBy'] ?? 'createdAt';
        $sortOrder = ($filters['sortOrder'] ?? 'desc') === 'desc' ? 'desc' : 'asc';
        $sortColumn = match ($sortBy) {
            'action' => 'action',
            'status' => 'status',
            default => 'created_at',
        };

        // Finding #83 (2026-12-30): clamp page/per_page server-side so
        // ?page=999999999 cannot turn into a deep-offset query, whatever
        // the client sends. paginate() would otherwise resolve the
        // unbounded page straight from the request.
        $perPage = max(1, min(100, (int) ($filters['per_page'] ?? 20)));
        $page = max(1, min(10000, (int) ($filters['page'] ?? request()?->query('page', 1))));

        $results = $this->query($filters, $viewer)
            ->with('user:id,name,email')
            ->orderBy($sortColumn, $sortOrder)
            ->paginate($perPage, ['*'], 'page', $page);

        // Legacy rows without a target_name snapshot: one grouped
        // query per distinct type in the page, not one per row.
        AuditTargetNameResolver::fillMissing(collect($results->items()));

        return $results;
    }

    public function find(string $logId, ?User $viewer = null): ?AuditLog
    {
        $log = AuditLog::query()
            ->visibleTo($viewer)
            ->with('user:id,name,email')
            ->find($logId);

        if ($log !== null) {
            AuditTargetNameResolver::fillMissing(collect([$log]));
        }

        return $log;
    }

    public function bulkTag(array $logIds, string $tag, ?User $viewer = null): int
    {
        // Only tag rows the viewer may see.
        $visibleIds = AuditLog::query()
            ->visibleTo($viewer)
            ->whereIn('id', $logIds)
            ->pluck('id')
            ->all();

        $now = now();
        $records = [];
        foreach ($visibleIds as $logId) {
            $records[] = [
                'id' => (string) Str::uuid(),
                'audit_log_id' => $logId,
                'tag' => $tag,
                'created_at' => $now,
            ];
        }

        if (empty($records)) {
            return 0;
        }

        // Unique (audit_log_id, tag) index: ignore duplicates and
        // report only rows actually inserted, so re-tagging the same
        // logs does not overstate the count.
        return AuditLogTag::insertOrIgnore($records);
    }

    public function summary(array $filters = [], ?User $viewer = null): array
    {
        // Counts respect classification visibility: regular admins do
        // not learn how many restricted rows exist.
        $summary = $this->query($filters, $viewer)
            ->selectRaw("
                COUNT(*) as total,
                SUM(CASE WHEN status = 'failure' THEN 1 ELSE 0 END) as failed_count,
                SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_count,
                MIN(retention_date) as oldest_retention
            ")->first();

        $total = (int) ($summary->total ?? 0);
        $failedCount = (int) ($summary->failed_count ?? 0);
        $successCount = (int) ($summary->success_count ?? 0);
        $oldestRetention = $summary->oldest_retention ?? null;
        $retentionDaysRemaining = $oldestRetention
            ? now()->diffInDays(Carbon::parse($oldestRetention), false)
            : 0;

        return [
            'totalEvents' => $total,
            'successRate' => $total > 0 ? round(($successCount / $total) * 100, 2) : 0.0,
            'failedCount' => $failedCount,
            'retentionDaysRemaining' => max(0, (int) $retentionDaysRemaining),
        ];
    }
}

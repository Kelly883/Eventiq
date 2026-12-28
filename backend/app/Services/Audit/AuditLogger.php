<?php

namespace App\Services\Audit;

use App\Features\Compliance\Enums\AuditLogAction;
use App\Features\Compliance\Enums\AuditLogStatus;
use App\Features\Compliance\Enums\AuditLogTargetType;
use App\Features\Compliance\Enums\ComplianceClassification;
use App\Features\Compliance\Models\AuditLog as ComplianceAuditLog;
use App\Models\User;
use App\Support\AuditClassification;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

class AuditLogger
{
    public static function log(
        string|AuditLogAction $action,
        ?User $user,
        string $resourceType = 'event',
        ?string $resourceId = null,
        ?string $description = null,
        ?array $oldValues = null,
        ?array $newValues = null,
        ?Request $request = null,
        ?string $status = null,
        ?string $classification = null,
    ): ComplianceAuditLog {
        // Canonicalize aliases; unregistered actions persist verbatim
        // (tolerant cast) and are logged loudly. Previously unknown
        // actions were silently recorded as 'user_login'.
        $actionValue = $action instanceof AuditLogAction
            ? $action->value
            : AuditLogAction::normalize($action)?->value ?? $action;
        $targetValue = AuditLogTargetType::normalize($resourceType)?->value ?? $resourceType;
        if (! $action instanceof AuditLogAction && AuditLogAction::normalize($action) === null) {
            Log::channel('audit')->error('audit_log_unregistered_action', [
                'action' => $action,
                'target_type' => $targetValue,
                'target_id' => $resourceId,
            ]);
        }

        $metadata = [];
        if ($request) {
            $metadata = [
                // ip is masked at write time by AuditSanitizer; url is
                // path-only so query-string tokens never persist.
                'ip' => $request->ip(),
                'user_agent' => $request->userAgent(),
                'method' => $request->method(),
                'url' => '/'.ltrim($request->path(), '/'),
                'request_id' => $request->header('X-Request-ID') ?? uniqid(),
            ];
        }

        $changedFields = [];
        if ($oldValues !== null && $newValues !== null) {
            $oldScalars = array_filter($oldValues, fn ($v) => ! is_array($v) && ! is_object($v));
            $newScalars = array_filter($newValues, fn ($v) => ! is_array($v) && ! is_object($v));
            $changedFields = array_keys(array_diff_assoc($newScalars, $oldScalars));
        }

        $attributes = [
            'user_id' => $user?->id ?? auth()->id(),
            'action' => $actionValue,
            'target_type' => $targetValue,
            'target_id' => $resourceId,
            'changed_fields' => $changedFields,
            'request_data' => $newValues,
            'response_data' => $oldValues,
            'ip_address' => $metadata['ip'] ?? null,
            'user_agent' => $metadata['user_agent'] ?? null,
            'metadata' => $metadata,
            'compliance_classification' => AuditClassification::resolve($actionValue, $classification),
            'status' => $status !== null && AuditLogStatus::tryFrom($status) !== null
                ? $status
                : 'success',
            'retention_date' => now()->addYears(7),
        ];
        if ($description !== null) {
            $attributes['description'] = $description;
        }

        // Savepoint-wrapped best-effort: callers invoke this
        // inside their own transactions (event create); an audit
        // insert failure must not poison that transaction
        // (25P02 on every later statement) or fail the business
        // write. Primary SQLSTATE/query logged, unsaved model
        // returned so the typed contract holds.
        try {
            $created = \App\Support\SafeSavepoint::run(
                'audit_logger',
                fn () => ComplianceAuditLog::create($attributes),
                ['action' => $actionValue],
            );
            if ($created instanceof ComplianceAuditLog) {
                return $created;
            }
            throw new \RuntimeException('audit write failed (see best_effort.failed log)');
        } catch (\Throwable $e) {
            Log::channel('audit')->error('audit_logger_write_failed', [
                'action' => $actionValue,
                'error' => $e->getMessage(),
                'class' => get_class($e),
                'sqlstate' => $e instanceof \Illuminate\Database\QueryException
                    ? (string) ($e->errorInfo[0] ?? $e->getCode()) : null,
                'sql' => $e instanceof \Illuminate\Database\QueryException
                    ? $e->getSql() : null,
            ]);

            return new ComplianceAuditLog($attributes);
        }
    }

    public static function forEvent(
        string|AuditLogAction $action,
        ?User $user,
        ?string $eventId,
        ?array $oldValues = null,
        ?array $newValues = null,
        ?Request $request = null,
        ?string $description = null
    ): ComplianceAuditLog {
        return self::log($action, $user, 'event', $eventId, $description, $oldValues, $newValues, $request);
    }
}

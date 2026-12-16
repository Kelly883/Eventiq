<?php

namespace App\Services\Audit;

use App\Features\Compliance\Enums\AuditLogAction;
use App\Features\Compliance\Models\AuditLog as ComplianceAuditLog;
use App\Models\User;
use Illuminate\Http\Request;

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
    ): ComplianceAuditLog {
        // Canonicalize aliases; unregistered actions persist verbatim
        // (tolerant cast) and are logged loudly. Previously unknown
        // actions were silently recorded as 'user_login'.
        $actionValue = $action instanceof AuditLogAction
            ? $action->value
            : AuditLogAction::normalize($action)?->value ?? $action;
        if (! $action instanceof AuditLogAction && AuditLogAction::normalize($action) === null) {
            \Illuminate\Support\Facades\Log::channel('audit')->error('audit_log_unregistered_action', [
                'action' => $action,
                'target_type' => $targetValue,
                'target_id' => $resourceId,
            ]);
        }
        $targetValue = \App\Features\Compliance\Enums\AuditLogTargetType::normalize($resourceType)?->value ?? $resourceType;
        $metadata = [];

        if ($request) {
            $metadata = array_merge($metadata, [
                'ip' => $request->ip(),
                'user_agent' => $request->userAgent(),
                'method' => $request->method(),
                'url' => $request->fullUrl(),
                'request_id' => $request->header('X-Request-ID') ?? uniqid(),
            ]);
        }

        $changedFields = [];
        if ($oldValues !== null && $newValues !== null) {
            // Filter to scalar values to avoid Array to string conversion for nested relations like ticketTiers
            $oldScalars = array_filter($oldValues, fn($v) => !is_array($v) && !is_object($v));
            $newScalars = array_filter($newValues, fn($v) => !is_array($v) && !is_object($v));
            $changedFields = array_keys(array_diff_assoc($newScalars, $oldScalars));
        }

        return ComplianceAuditLog::create([
            'user_id' => $user?->id,
            'action' => $actionValue,
            'target_type' => $targetValue,
            'target_id' => $resourceId,
            'description' => $description,
            'changed_fields' => $changedFields,
            'request_data' => $newValues,
            'response_data' => $oldValues,
            'ip_address' => $metadata['ip'] ?? null,
            'user_agent' => $metadata['user_agent'] ?? null,
            'metadata' => $metadata,
            'compliance_classification' => 'internal',
            'status' => 'success',
        ]);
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

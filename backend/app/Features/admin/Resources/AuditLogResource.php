<?php

namespace App\Features\admin\Resources;

use App\Support\AuditSanitizer;
use BackedEnum;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Matches TS AuditLog (admin.types). Payloads sanitized on read,
 * IP masked — works with either AuditLog model.
 */
class AuditLogResource extends JsonResource
{
    public function toArray($request): array
    {
        $log = $this->resource;
        $value = fn ($v) => $v instanceof BackedEnum ? $v->value : $v;

        return [
            'id' => (string) $log->id,
            'userId' => $log->user_id ? (string) $log->user_id : null,
            'action' => $value($log->action),
            'targetType' => $value($log->target_type),
            'targetId' => $log->target_id !== null ? (string) $log->target_id : null,
            'targetName' => method_exists($log, 'getTargetName') ? $log->getTargetName() : null,
            'description' => $log->description !== null
                ? AuditSanitizer::sanitizeString($log->description)
                : null,
            'status' => self::normalizeStatus($value($log->status ?? null), $log->error_message ?? null),
            'errorMessage' => ! empty($log->error_message)
                ? AuditSanitizer::sanitizeString((string) $log->error_message)
                : null,
            'source' => $value($log->source ?? null),
            'complianceClassification' => $value($log->compliance_classification ?? null),
            'metadata' => AuditSanitizer::sanitizeJsonField($log->metadata) ?: [],
            'changedFields' => AuditSanitizer::sanitizeJsonField($log->changed_fields ?? null),
            'ipAddress' => AuditSanitizer::maskIp($log->ip_address ?? null),
            'createdAt' => $log->created_at?->toIso8601String(),
            'performedByName' => $log->relationLoaded('user') ? $log->user?->name : null,
        ];
    }

    /** Legacy rows use failed/succeeded/completed; an error message
     *  always means failure even if status was defaulted to success. */
    private static function normalizeStatus(mixed $status, mixed $errorMessage): ?string
    {
        if (! empty($errorMessage)) {
            return 'failure';
        }
        return match (strtolower((string) ($status ?? ''))) {
            'failed', 'error', 'failure' => 'failure',
            'succeeded', 'completed', 'complete', 'success' => 'success',
            '' => null,
            default => strtolower((string) $status),
        };
    }
}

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
            'status' => $value($log->status ?? null),
            'complianceClassification' => $value($log->compliance_classification ?? null),
            'metadata' => AuditSanitizer::sanitizeJsonField($log->metadata) ?: [],
            'changedFields' => AuditSanitizer::sanitizeJsonField($log->changed_fields ?? null),
            'ipAddress' => AuditSanitizer::maskIp($log->ip_address ?? null),
            'createdAt' => $log->created_at?->toIso8601String(),
            'performedByName' => $log->relationLoaded('user') ? $log->user?->name : null,
        ];
    }
}

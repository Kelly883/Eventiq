<?php

namespace App\Features\Compliance\Resources;

use App\Features\Compliance\Models\AuditLog;
use App\Models\User;
use App\Support\AuditSanitizer;
use BackedEnum;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Compliance audit row. Every payload field is sanitized on read
 * (legacy rows included), IPs masked, enums serialized to values.
 * List mode omits request/response payloads (detail only).
 */
class AuditLogResource extends JsonResource
{
    public bool $detail = true;

    public function listMode(): static
    {
        $this->detail = false;

        return $this;
    }

    public function toArray($request): array
    {
        $resource = $this->resource instanceof AuditLog
            ? $this->resource
            : new AuditLog($this->resource->toArray());

        $value = fn ($v) => $v instanceof BackedEnum ? $v->value : $v;
        $user = $resource->relationLoaded('user') ? $resource->user : null;

        return [
            'id' => (string) $resource->id,
            'userId' => $resource->user_id !== null ? (string) $resource->user_id : null,
            'performedByName' => $user instanceof User ? $user->name : null,
            'performedByEmail' => $user instanceof User ? $user->email : null,
            'action' => $value($resource->action),
            'targetType' => $value($resource->target_type),
            'targetId' => $resource->target_id !== null ? (string) $resource->target_id : null,
            'targetName' => $resource->getTargetName(),
            'description' => $resource->description !== null
                ? AuditSanitizer::sanitizeString($resource->description)
                : null,
            'source' => $resource->source,
            'ipAddress' => AuditSanitizer::maskIp($resource->ip_address),
            'userAgent' => $resource->user_agent !== null ? mb_substr($resource->user_agent, 0, 255) : null, // PRD 294 truncation
            'geolocation' => AuditSanitizer::sanitizeJsonField($resource->geolocation),
            'requestData' => $this->detail
                ? AuditSanitizer::sanitizeJsonField($resource->request_data)
                : null,
            'responseData' => $this->detail
                ? AuditSanitizer::sanitizeJsonField($resource->response_data)
                : null,
            'changedFields' => AuditSanitizer::sanitizeJsonField($resource->changed_fields),
            'errorMessage' => $resource->error_message !== null
                ? AuditSanitizer::sanitizeString($resource->error_message)
                : null,
            'errorCode' => $resource->error_code,
            'status' => $value($resource->status),
            'complianceClassification' => $value($resource->compliance_classification),
            'retentionDate' => $resource->retention_date?->toIso8601String(),
            'retentionReason' => $resource->retention_reason,
            'metadata' => AuditSanitizer::sanitizeJsonField($resource->metadata) ?: [],
            'createdAt' => $resource->created_at?->toIso8601String(),
            'updatedAt' => $resource->updated_at?->toIso8601String(),
            'deletedAt' => $resource->deleted_at?->toIso8601String(),
        ];
    }
}

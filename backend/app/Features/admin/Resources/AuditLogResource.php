<?php

namespace App\Features\admin\Resources;

use BackedEnum;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Matches TS AuditLog. Works with either AuditLog model (App\Models or
 * Compliance) since both share the audit_logs table.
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
            'description' => $log->description ?? null,
            'status' => $value($log->status ?? null),
            'metadata' => $log->metadata ?: [],
            'changedFields' => $log->changed_fields ?? null,
            'ipAddress' => $log->ip_address ?? null,
            'createdAt' => $log->created_at?->toIso8601String(),
            'performedByName' => $log->relationLoaded('user') ? $log->user?->name : null,
        ];
    }
}

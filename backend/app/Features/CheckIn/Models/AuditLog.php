<?php

namespace App\Features\CheckIn\Models;

use App\Models\AuditLog as BaseAuditLog;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Check-in audit rows: target_type='ticket', target_id=tickets.id,
 * event context in metadata.event_id (string). The previous
 * event_id/ticket_id/details columns do not exist on audit_logs.
 */
class AuditLog extends BaseAuditLog
{
    protected $fillable = [
        'user_id',
        'action',
        'target_type',
        'target_id',
        'target_name',
        'description',
        'status',
        'source',
        'ip_address',
        'user_agent',
        'geolocation',
        'request_data',
        'response_data',
        'changed_fields',
        'metadata',
        'compliance_classification',
        'retention_date',
        'retention_reason',
        'error_message',
        'error_code',
    ];

    /** Valid when target_type='ticket'. */
    public function ticket(): BelongsTo
    {
        return $this->belongsTo(\App\Features\Checkout\Models\Ticket::class, 'target_id');
    }

    public function scopeByEvent($query, string $eventId)
    {
        return $query->where(function ($q) use ($eventId) {
            $q->where(fn ($w) => $w->where('target_type', 'event')->where('target_id', $eventId))
                ->orWhere('metadata->event_id', $eventId);
        });
    }
}

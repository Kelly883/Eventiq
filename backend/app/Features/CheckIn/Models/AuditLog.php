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

    /**
     * Valid when target_type='ticket'. target_id is free-form text and
     * may hold legacy non-UUID values, so compare as text: a bogus
     * value misses instead of raising 22P02 against the uuid PK.
     */
    public function ticket(): BelongsTo
    {
        $instance = $this->newRelatedInstance(\App\Features\Checkout\Models\Ticket::class);

        return new \App\Support\Relations\TextKeyBelongsTo(
            $instance->newQuery(),
            $this,
            'target_id',
            $instance->getKeyName(),
            'ticket'
        );
    }

    /** Brief field names mapped onto the real audit_logs schema. */
    public function getEventIdAttribute(): ?string
    {
        $id = $this->metadata['event_id'] ?? ($this->target_type === 'event' ? $this->target_id : null);

        return $id !== null ? (string) $id : null;
    }

    public function getTicketIdAttribute(): ?string
    {
        return $this->target_type === 'ticket' && $this->target_id !== null
            ? (string) $this->target_id : null;
    }

    public function getDetailsAttribute(): array
    {
        return is_array($this->metadata) ? $this->metadata : [];
    }

    /** Event row for metadata.event_id (no event_id column exists,
     *  so this cannot be a belongsTo relation). */
    public function eventRecord(): ?\App\Models\Event
    {
        return $this->event_id ? \App\Models\Event::query()->find($this->event_id) : null;
    }

    public function scopeByEvent($query, string $eventId)
    {
        return $query->where(function ($q) use ($eventId) {
            $q->where(fn ($w) => $w->where('target_type', 'event')->where('target_id', $eventId))
                ->orWhere('metadata->event_id', $eventId)
                // metadata may hold the id as a JSON number (int PKs);
                // JSON extraction then never equals the string form.
                ->when(ctype_digit($eventId), fn ($w) => $w->orWhere('metadata->event_id', (int) $eventId));
        });
    }
}

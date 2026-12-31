<?php

namespace App\Features\Refunds\Models;

use App\Models\Event;
use App\Models\Organizer;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class RefundPolicy extends Model
{
    use HasFactory, HasUuids;

    public $incrementing = false;
    protected $keyType = 'string';

    /**
     * Safe default (audit 2026-12-30 #23): a policy that does not
     * explicitly opt out requires approval. The column was added
     * with DEFAULT false, silently making legacy policies
     * auto-approve refunds of any amount; the corrective
     * migration backfills that shape, and this default keeps new
     * rows fail-safe regardless of the database default.
     */
    protected $attributes = [
        'requires_approval' => true,
    ];

    protected $fillable = [
        'event_id', 'organizer_id', 'description', 'refund_window_days',
        'refund_percentage_before_event', 'refund_percentage_after_event_start',
        'allow_refunds_after_event_start', 'processing_time_business_days',
        'allowed_refund_methods', 'requires_approval', 'auto_approve_threshold',
        'max_refunds_per_user', 'refund_reasons', 'cancellation_policy', 'is_active',
    ];

    protected $casts = [
        'refund_window_days' => 'integer',
        'processing_time_business_days' => 'integer',
        'max_refunds_per_user' => 'integer',
        'refund_percentage_before_event' => 'decimal:2',
        'refund_percentage_after_event_start' => 'decimal:2',
        'auto_approve_threshold' => 'decimal:2',
        'allow_refunds_after_event_start' => 'boolean',
        'requires_approval' => 'boolean',
        'is_active' => 'boolean',
        'allowed_refund_methods' => 'array',
        'refund_reasons' => 'array',
    ];

    public static function newFactory()
    {
        return \Database\Factories\RefundPolicyFactory::new();
    }

    public function event(): BelongsTo { return $this->belongsTo(Event::class); }
    public function organizer(): BelongsTo { return $this->belongsTo(Organizer::class); }
    public function refundRequests(): HasMany { return $this->hasMany(RefundRequest::class, 'refund_policy_id'); }

    /** Frozen copy of the terms applied to a refund request. */
    public function snapshot(): array
    {
        return [
            'refund_policy_id' => $this->id,
            'refund_window_days' => $this->refund_window_days,
            'refund_percentage_before_event' => $this->refund_percentage_before_event,
            'refund_percentage_after_event_start' => $this->refund_percentage_after_event_start,
            'allow_refunds_after_event_start' => (bool) $this->allow_refunds_after_event_start,
            'processing_time_business_days' => $this->processing_time_business_days,
            'allowed_refund_methods' => $this->allowed_refund_methods,
            'refund_reasons' => $this->refund_reasons,
            'max_refunds_per_user' => $this->max_refunds_per_user,
            'captured_at' => now()->toIso8601String(),
        ];
    }

    public function getFormattedWindowAttribute(): string
    {
        $days = $this->refund_window_days;
        if ($days === null) {
            return 'Refunds allowed until the event starts';
        }
        return 'Refunds allowed within ' . $days . ' ' . ($days === 1 ? 'day' : 'days') . ' of purchase';
    }

    public function scopeActive($query)
    {
        return $query->where('is_active', true);
    }

    public function scopeForEvent($query, string|int $eventId)
    {
        return $query->where('event_id', $eventId);
    }
}

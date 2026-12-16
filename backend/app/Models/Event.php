<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\SoftDeletes;

class Event extends Model
{
    use HasFactory, SoftDeletes;

    /**
     * Always eager-load the organizer relation to prevent N+1 queries on
     * event lists. Analytics metrics are intentionally NOT eager-loaded by
     * default because they add query weight to every event list. Admin/detail
     * controllers should call ->with('analyticsEventsMetric') explicitly
     * when those metrics are actually needed.
     */
    protected $with = ['organizer'];

        protected $fillable = [
        'organizer_id',
        'user_id',
        'title',
        'slug',
        'description',
        'start_datetime',
        'end_datetime',
        'venue_name',
        'venue_address',
        'latitude',
        'longitude',
        'banner_image_url',
        'capacity',
        'status',
        'is_public',
        'flag_reason',
        'flag_date',
        'moderated_by',
        'moderated_at',
        'moderation_reason',
        'category',
        'version',
        'created_at',
        'updated_at',
    ];

    protected $casts = [
        'start_datetime' => 'datetime',
        'end_datetime' => 'datetime',
        'latitude' => 'decimal:7',
        'longitude' => 'decimal:7',
        'capacity' => 'integer',
        'is_public' => 'boolean',
        'deleted_at' => 'datetime',
        'flag_date' => 'datetime',
        'moderated_at' => 'datetime',
        'version' => 'integer',
    ];

    protected static function booted(): void
    {
                static::creating(function (Event $event) {
            if ($event->capacity === null || $event->capacity < 0) {
                throw new \InvalidArgumentException('Event capacity is required and must be a non-negative integer.');
            }
            if ($event->start_datetime && $event->end_datetime) {
                $start = \Carbon\Carbon::parse($event->start_datetime);
                $end = \Carbon\Carbon::parse($event->end_datetime);
                if ($end->lessThanOrEqualTo($start)) {
                    throw new \InvalidArgumentException('Event end_datetime must be after start_datetime.');
                }
            }
            // Fix #4: Initialize version for optimistic locking
            if ($event->version === null) {
                $event->version = 1;
            }
        });

                static::updating(function (Event $event) {
            if ($event->isDirty('capacity') && ($event->capacity === null || $event->capacity < 0)) {
                throw new \InvalidArgumentException('Event capacity is required and must be a non-negative integer.');
            }
            // Validate on update only when both fields are present
            if ($event->start_datetime && $event->end_datetime) {
                $start = \Carbon\Carbon::parse($event->start_datetime);
                $end = \Carbon\Carbon::parse($event->end_datetime);
                if ($end->lessThanOrEqualTo($start)) {
                    throw new \InvalidArgumentException('Event end_datetime must be after start_datetime.');
                }
            }
            // Version is incremented explicitly in controller when optimistic locking is used
        });
    }

    public function setVenueLatitudeAttribute($value): void
    {
        $this->attributes['latitude'] = $value;
    }

    public function getVenueLatitudeAttribute()
    {
        return $this->attributes['latitude'] ?? null;
    }

    public function setVenueLongitudeAttribute($value): void
    {
        $this->attributes['longitude'] = $value;
    }

    public function getVenueLongitudeAttribute()
    {
        return $this->attributes['longitude'] ?? null;
    }

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function venueStaff(): BelongsToMany
    {
        return $this->belongsToMany(User::class, 'event_venue_staff')->withTimestamps();
    }

    public function ticketTiers(): HasMany
    {
        // Was previously `$this->hasMany(TicketTier::class)->touch('updated_at')`.
        // Relation::touch() returns void and immediately executes a raw
        // UPDATE against every related row as a side effect of just
        // *defining* the relationship -- it isn't a fluent query-builder
        // modifier. That meant calling ticketTiers() at all (directly, or
        // via ->with('ticketTiers') eager loading) threw a fatal TypeError,
        // since void can't satisfy this method's own `: HasMany` return
        // type. The likely original intent -- touching the parent Event's
        // updated_at whenever one of its ticket tiers changes -- is a
        // separate Laravel feature entirely: TicketTier::$touches, set on
        // the child model, not something the parent's relationship
        // definition does.
        return $this->hasMany(TicketTier::class);
    }

    public function pricingWindows(): HasMany
    {
        return $this->hasMany(\App\Features\Pricing\Models\PricingWindow::class);
    }

    public function analyticsEventsMetric(): HasOne
    {
        return $this->hasOne(AnalyticsEventsMetric::class);
    }

    public function refundRequests(): HasMany
    {
        return $this->hasMany(\App\Features\Refunds\Models\RefundRequest::class);
    }

    public function refundPolicies(): HasMany
    {
        return $this->hasMany(\App\Features\Refunds\Models\RefundPolicy::class);
    }

    public function activeRefundPolicy(): HasOne
    {
        return $this->hasOne(\App\Features\Refunds\Models\RefundPolicy::class)
            ->where('is_active', true)
            ->latestOfMany();
    }

    public function scopeWhereNotDeleted($query)
    {
        return $query->whereNull('deleted_at');
    }

    public function scopePublished($query)
    {
        return $query->where('status', 'published');
    }

    public function scopeUpcoming($query)
    {
        return $query->where('status', 'published')
            ->where('start_datetime', '>', now());
    }

    public function scopeUpcomingFirst($query)
    {
        return $query->orderBy('start_datetime', 'asc');
    }

    public function scopeByCategory($query, $category)
    {
        return $query->where('category', $category);
    }

    public function scopeByOrganizer($query, $organizerId)
    {
        return $query->where('organizer_id', $organizerId);
    }

    public function scopeByStatus($query, $status)
    {
        return $query->where('status', $status instanceof \BackedEnum ? $status->value : $status);
    }

    public function scopeDraft($query)
    {
        return $query->where('status', 'draft');
    }

    public function scopeFlagged($query)
    {
        return $query->where('status', 'flagged');
    }

    public function scopeCancelled($query)
    {
        return $query->where('status', 'cancelled');
    }

    public function tickets(): HasMany
    {
        return $this->hasMany(\App\Features\Checkout\Models\Ticket::class, 'event_id');
    }

    public function orders(): HasMany
    {
        return $this->hasMany(\App\Features\Checkout\Models\Order::class, 'event_id');
    }

    public function moderatedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'moderated_by');
    }

    public function scopeAvailable($query)
    {
        return $query->whereHas('ticketTiers', function ($q) {
            $q->where('is_active', true)
              ->where(function ($sub) {
                  $sub->whereNull('quantity')
                      ->orWhereRaw('quantity > sold_count');
              });
        });
    }

    public function scopeSearch($query, string $search)
    {
        return $query->where(function ($q) use ($search) {
            $q->where('title', 'like', "%{$search}%")
              ->orWhere('description', 'like', "%{$search}%")
              ->orWhere('venue_name', 'like', "%{$search}%")
              ->orWhere('category', 'like', "%{$search}%");
        });
    }

    /**
     * Constrain published-event browsing to a relative calendar window so the
     * homepage QuickFilters (Today / This week / This month) actually filter,
     * rather than remaining visual-only. Unknown or missing windows are
     * intentionally no-ops so callers can rely on a lenient default.
     */
    public function scopeWithinWindow($query, string $window)
    {
        $start = now();

        $end = match ($window) {
            'today' => now()->endOfDay(),
            'week' => now()->addWeek(),
            'month' => now()->addMonth(),
            default => null,
        };

        if ($end === null) {
            return $query;
        }

        return $query->where('start_datetime', '>=', $start)
            ->where('start_datetime', '<=', $end);
    }

    public function getStatusBadgeColor(): string
    {
        return match ($this->status) {
            'published' => 'green',
            'draft' => 'gray',
            'cancelled' => 'red',
            'flagged' => 'orange',
            default => 'gray',
        };
    }

    public function getStatusLabel(): string
    {
        return match ($this->status) {
            'published' => 'Published',
            'draft' => 'Draft',
            'cancelled' => 'Cancelled',
            'flagged' => 'Flagged',
            default => ucfirst($this->status),
        };
    }
}

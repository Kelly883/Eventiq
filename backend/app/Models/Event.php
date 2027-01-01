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

    /**
     * Display URL for the banner. Legacy app-host /storage URLs
     * point at Render's ephemeral disk and 404 after redeploy
     * (homepage grey boxes, events 15-18); BannerUrl reports those
     * as null once the file is gone so clients render their
     * placeholder. Raw value stays available via getRawOriginal()
     * for upload cleanup/audit.
     */
    public function getBannerImageUrlAttribute($value): ?string
    {
        return \App\Support\BannerUrl::publicUrl($value);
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
        // See Webhook::latestDelivery(): latestOfMany() would MAX() the
        // uuid primary key, which Postgres cannot do.
        return $this->hasOne(\App\Features\Refunds\Models\RefundPolicy::class)
            ->where('is_active', true)
            ->whereRaw(
                'refund_policies.id = ('
                .'select p2.id from refund_policies p2 '
                .'where p2.event_id = refund_policies.event_id and p2.is_active '
                .'order by p2.created_at desc, p2.id desc limit 1)'
            );
    }

    public function scopeWhereNotDeleted($query)
    {
        return $query->whereNull('deleted_at');
    }

    public function scopePublished($query)
    {
        return $query->where('status', 'published');
    }

    /**
     * Events an anonymous visitor may see: published AND not marked
     * private (is_public). Every public discovery surface (browse,
     * detail, related, Features public API, calendar) must use this
     * rather than published() alone.
     */
    public function scopePubliclyVisible($query)
    {
        return $query->where('events.status', 'published')
            ->where('events.is_public', true);
    }

    /**
     * Not-yet-finished events (ongoing included). Public browsing
     * defaults to this so past events don't fill the first page
     * oldest-first; callers opt into history explicitly.
     */
    public function scopeNotEnded($query)
    {
        return $query->where('events.end_datetime', '>=', now());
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
        // Case-insensitive on every engine: Postgres `=` is case-sensitive
        // (footer links send lowercase, organizers store "Music"), SQLite
        // `=` is too. lower() is portable across both.
        return $query->whereRaw('LOWER(events.category) = LOWER(?)', [trim((string) $category)]);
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
              ->where('status', 'published')
              ->where(function ($sub) {
                  $sub->whereNull('is_visible')->orWhere('is_visible', true);
              })
              ->where(function ($sub) {
                  $sub->whereNull('quantity')
                      ->orWhereRaw('quantity > sold_count');
              });
        });
    }

    public function scopeSearch($query, string $search)
    {
        // Escape LIKE wildcards so a visitor searching "100%" or "A_B"
        // matches those characters literally instead of acting as a
        // pattern. '!' as the escape char, not backslash: a backslash
        // in ESCAPE '\\' breaks PDO-pgsql placeholder parsing
        // (HY093) when more bindings follow. LOWER() both sides
        // because Postgres LIKE is case-sensitive.
        $escaped = str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $search);
        $pattern = '%' . $escaped . '%';

        return $query->where(function ($q) use ($pattern) {
            foreach (['title', 'description', 'venue_name', 'category'] as $column) {
                $q->orWhereRaw("LOWER(events.{$column}) LIKE LOWER(?) ESCAPE '!'", [$pattern]);
            }
        });
    }

    /**
     * Distinct categories of publicly visible, not-yet-ended events with
     * real counts, for the category browse surfaces. Case variants of
     * the same category ("Music" / "music") collapse into one entry
     * whose slug is the lowercased value -- byCategory() matches
     * case-insensitively, so the slug always resolves.
     *
     * @return \Illuminate\Support\Collection<int, array{id: string, slug: string, name: string, events_count: int}>
     */
    public static function publicCategoryCounts(): \Illuminate\Support\Collection
    {
        return static::query()
            ->publiclyVisible()
            ->notEnded()
            ->whereNotNull('category')
            ->selectRaw('LOWER(category) as category_slug, count(*) as events_count')
            ->groupByRaw('LOWER(category)')
            ->orderByRaw('LOWER(category)')
            ->get()
            ->filter(fn ($row) => trim((string) $row->category_slug) !== '')
            ->map(fn ($row) => [
                'id' => $row->category_slug,
                'slug' => $row->category_slug,
                'name' => ucwords($row->category_slug),
                'events_count' => (int) $row->events_count,
            ])
            ->values();
    }

    /**
     * Related publicly visible, upcoming events for the detail page:
     * same category first (case-insensitive), then same organizer,
     * soonest first within each group. Excludes the event itself and
     * anything draft/cancelled/private/past.
     *
     * @return \Illuminate\Database\Eloquent\Collection<int, static>
     */
    public function relatedPublic(int $limit = 6): \Illuminate\Database\Eloquent\Collection
    {
        $limit = max(1, min($limit, 24));

        $base = fn () => static::query()
            ->publiclyVisible()
            ->notEnded()
            ->where('events.id', '!=', $this->id)
            ->with([
                'organizer',
                'ticketTiers' => fn ($q) => $q->publicEager(),
                // Bounded legacy eager load (#60).
                'ticketTiers.pricingWindows' => fn ($q) => $q->publicEager(),
            ])
            ->orderBy('events.start_datetime')
            ->orderBy('events.id');

        $related = collect();

        if ($this->category !== null && trim((string) $this->category) !== '') {
            $related = $base()->byCategory($this->category)->limit($limit)->get();
        }

        if ($related->count() < $limit && $this->organizer_id) {
            $more = $base()
                ->where('events.organizer_id', $this->organizer_id)
                ->whereNotIn('events.id', $related->pluck('id')->all())
                ->limit($limit - $related->count())
                ->get();
            $related = $related->concat($more);
        }

        return new \Illuminate\Database\Eloquent\Collection($related->values()->all());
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

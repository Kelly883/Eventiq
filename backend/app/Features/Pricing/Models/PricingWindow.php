<?php

namespace App\Features\Pricing\Models;

use App\Models\Event;
use App\Models\TicketTier;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Str;

class PricingWindow extends Model
{
    use HasFactory, SoftDeletes;

    /** Audit #60: creation caps for non-trashed windows. */
    public const MAX_PER_EVENT = 200;
    public const MAX_PER_TIER = 50;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'id',
        'event_id',
        'ticket_category_id',
        'window_name',
        'start_date_time',
        'end_date_time',
        'price',
        'quantity_limit',
        'quantity_sold',
        'is_active',
        'priority',
    ];

    protected $casts = [
        'id' => 'string',
        'start_date_time' => 'datetime',
        'end_date_time' => 'datetime',
        'price' => 'decimal:2',
        'quantity_limit' => 'integer',
        'quantity_sold' => 'integer',
        'is_active' => 'boolean',
        'priority' => 'integer',
        'deleted_at' => 'datetime',
    ];

    protected $appends = [
        'available_quantity',
    ];

    protected static function booted(): void
    {
        static::creating(function (self $model) {
            if (empty($model->id)) {
                $model->id = (string) Str::uuid();
            }

            if ($model->quantity_sold < 0) {
                throw new \InvalidArgumentException('Quantity sold cannot be negative.');
            }

            if ($model->price < 0) {
                throw new \InvalidArgumentException('Price cannot be negative.');
            }

            if ($model->priority < 0) {
                throw new \InvalidArgumentException('Priority cannot be negative.');
            }
        });

        static::updating(function (self $model) {
            if ($model->quantity_sold < 0) {
                throw new \InvalidArgumentException('Quantity sold cannot be negative.');
            }

            if ($model->price < 0) {
                throw new \InvalidArgumentException('Price cannot be negative.');
            }

            if ($model->priority < 0) {
                throw new \InvalidArgumentException('Priority cannot be negative.');
            }
        });
    }

    public function event(): BelongsTo
    {
        return $this->belongsTo(Event::class, 'event_id');
    }

    public function ticketTier(): BelongsTo
    {
        return $this->belongsTo(TicketTier::class, 'ticket_category_id');
    }

    /**
     * Scope: Only currently active windows (is_active = true, within date range, not soft-deleted).
     * Uses now() for database-agnostic time comparison.
     */
    public function scopeActive($query)
    {
        return $query->where('is_active', true)
            ->whereNull('deleted_at')
            ->where('start_date_time', '<=', now())
            ->where('end_date_time', '>=', now());
    }

    /**
     * Scope: Windows for a specific event.
     */
    public function scopeForEvent($query, $eventId)
    {
        return $query->where('event_id', $eventId);
    }

    /**
     * Scope: Windows for a specific ticket tier (category).
     */
    public function scopeForTicketTier($query, $ticketCategoryId)
    {
        return $query->where('ticket_category_id', $ticketCategoryId);
    }

    /**
     * Scope: Windows ordered by priority (highest first), then start date.
     */
    public function scopePrioritized($query)
    {
        return $query->orderBy('priority', 'desc')->orderBy('start_date_time');
    }

    /**
     * Reserve window quantity atomically (race-safe checkout): a single
     * conditional UPDATE only lands when the whole quantity still fits
     * under quantity_limit, so concurrent checkouts can never oversell.
     * quantity_sold therefore counts paid orders plus live pending
     * reservations; see EffectivePricingService for the lifecycle.
     */
    public function incrementSold(int $quantity = 1): bool
    {
        if ($quantity < 1) {
            return false;
        }

        $affected = static::withTrashed()
            ->where('id', $this->id)
            ->where(function ($q) use ($quantity) {
                $q->whereNull('quantity_limit')
                    ->orWhereRaw('quantity_sold + ? <= quantity_limit', [$quantity]);
            })
            ->increment('quantity_sold', $quantity);

        if ($affected > 0) {
            $this->refresh();
            return true;
        }

        return false;
    }

    /**
     * Release previously reserved/sold window quantity. Conditional on
     * quantity_sold covering the release, so it can never go negative
     * even if called twice (callers also claim the order-item flag).
     */
    public function decrementSold(int $quantity = 1): bool
    {
        if ($quantity < 1) {
            return false;
        }

        $affected = static::withTrashed()
            ->where('id', $this->id)
            ->where('quantity_sold', '>=', $quantity)
            ->decrement('quantity_sold', $quantity);

        if ($affected > 0) {
            $this->refresh();
            return true;
        }

        return false;
    }

    /**
     * Check if the window has available capacity using fresh data from the database.
     */
    public function hasAvailability(): bool
    {
        $fresh = static::find($this->id);
        if (!$fresh) {
            return false;
        }

        if ($fresh->quantity_limit === null) {
            return true;
        }

        return $fresh->quantity_sold < $fresh->quantity_limit;
    }

    public function isActive(?\Carbon\Carbon $now = null): bool
    {
        $now = $now ?: now();

        return $this->is_active
            && $this->start_date_time->lte($now->copy()->startOfSecond())
            && $this->end_date_time->gte($now->copy()->startOfSecond());
    }

    public function getAvailableQuantityAttribute(): ?int
    {
        if ($this->quantity_limit === null) {
            return null;
        }

        return max(0, $this->quantity_limit - ($this->quantity_sold ?? 0));
    }

    /**
     * Audit #60 residual (legacy eager loads): public surfaces
     * eager-loaded ticketTiers.pricingWindows unconstrained, so a
     * legacy event with thousands of expired/inactive/future
     * windows hydrated all of them per public request despite the
     * creation cap. This constraint keeps only windows that can
     * still price or be the next price (active, price > 0, not
     * yet expired), ranked per (event, tier) in resolver
     * precedence order and capped at MAX_PER_TIER per tier via a
     * correlated count — an eager-load LIMIT would truncate
     * across tiers/events instead of per tier.
     */
    public function scopePublicEager($query)
    {
        $now = now();
        $nullSafeTier = \Illuminate\Support\Facades\DB::getDriverName() === 'mysql'
            ? 'pw2.ticket_category_id <=> pricing_windows.ticket_category_id'
            : 'pw2.ticket_category_id IS NOT DISTINCT FROM pricing_windows.ticket_category_id';

        return $query
            ->where('pricing_windows.is_active', true)
            ->where('pricing_windows.price', '>', 0)
            ->where('pricing_windows.end_date_time', '>=', $now)
            ->whereNull('pricing_windows.deleted_at')
            ->whereRaw(
                '(SELECT COUNT(*) FROM pricing_windows pw2 '
                .'WHERE pw2.event_id = pricing_windows.event_id '
                ."AND {$nullSafeTier} "
                .'AND pw2.is_active AND pw2.price > 0 '
                .'AND pw2.end_date_time >= ? AND pw2.deleted_at IS NULL '
                .'AND (COALESCE(pw2.priority, 0) > COALESCE(pricing_windows.priority, 0) '
                .'OR (COALESCE(pw2.priority, 0) = COALESCE(pricing_windows.priority, 0) '
                .'AND (pw2.start_date_time < pricing_windows.start_date_time '
                .'OR (pw2.start_date_time = pricing_windows.start_date_time '
                .'AND pw2.id < pricing_windows.id))))) < ?',
                [$now, self::MAX_PER_TIER]
            )
            ->orderBy('pricing_windows.start_date_time')
            ->orderBy('pricing_windows.id');
    }

    /**
     * Audit #60 residual: the creation cap was count-then-create
     * (concurrent creates both passed) and restore() bypassed it
     * entirely. Create/restore are single conditional statements
     * (autocommit-safe on the Neon pooler; derived-table counts
     * avoid MySQL error 1093). Null/false means a cap is reached.
     */
    public static function createWithinCap(array $attributes): ?static
    {
        $window = new static;
        $window->forceFill($attributes);
        if ($window->quantity_sold < 0 || $window->price < 0 || $window->priority < 0) {
            throw new \InvalidArgumentException('Pricing window price, priority and quantity_sold cannot be negative.');
        }
        if (empty($window->id)) {
            $window->id = (string) Str::uuid();
        }
        $now = now();
        $window->forceFill([
            'created_at' => $now,
            'updated_at' => $now,
            'deleted_at' => null,
        ]);

        $raw = $window->getAttributes();
        $columns = array_keys($raw);
        $placeholders = implode(', ', array_map(
            fn ($column) => '? as '.$column,
            $columns
        ));

        $tierCount = $window->ticket_category_id === null
            ? '(SELECT COUNT(*) FROM (SELECT 1 FROM pricing_windows '
                .'WHERE event_id = ? AND ticket_category_id IS NULL '
                .'AND deleted_at IS NULL) pw_tier) < ?'
            : '(SELECT COUNT(*) FROM (SELECT 1 FROM pricing_windows '
                .'WHERE event_id = ? AND ticket_category_id = ? '
                .'AND deleted_at IS NULL) pw_tier) < ?';
        $tierBindings = $window->ticket_category_id === null
            ? [$window->event_id, self::MAX_PER_TIER]
            : [$window->event_id, $window->ticket_category_id, self::MAX_PER_TIER];

        $inserted = \Illuminate\Support\Facades\DB::table('pricing_windows')
            ->insertUsing($columns, \Illuminate\Support\Facades\DB::query()
                ->selectRaw($placeholders, array_values($raw))
                ->whereRaw(
                    '(SELECT COUNT(*) FROM (SELECT 1 FROM pricing_windows '
                    .'WHERE event_id = ? AND deleted_at IS NULL) pw_event) < ?',
                    [$window->event_id, self::MAX_PER_EVENT]
                )
                ->whereRaw($tierCount, $tierBindings));

        if ($inserted !== 1) {
            return null;
        }

        $window->exists = true;
        $window->syncOriginal();
        // Conditional insert bypasses Eloquent events; fire
        // 'created' explicitly so PricingWindowObserver audit
        // logging (and any other created listeners) still run.
        $window->fireModelEvent('created', false);

        return $window->fresh() ?? $window;
    }

    public function restoreWithinCap(): bool
    {
        if (! $this->trashed()) {
            return true;
        }

        $query = \Illuminate\Support\Facades\DB::table('pricing_windows')
            ->where('id', $this->id)
            ->whereNotNull('deleted_at')
            ->whereRaw(
                '(SELECT COUNT(*) FROM (SELECT 1 FROM pricing_windows '
                .'WHERE event_id = ? AND deleted_at IS NULL) pw_event) < ?',
                [$this->event_id, self::MAX_PER_EVENT]
            );
        if ($this->ticket_category_id === null) {
            $query->whereRaw(
                '(SELECT COUNT(*) FROM (SELECT 1 FROM pricing_windows '
                .'WHERE event_id = ? AND ticket_category_id IS NULL '
                .'AND deleted_at IS NULL) pw_tier) < ?',
                [$this->event_id, self::MAX_PER_TIER]
            );
        } else {
            $query->whereRaw(
                '(SELECT COUNT(*) FROM (SELECT 1 FROM pricing_windows '
                .'WHERE event_id = ? AND ticket_category_id = ? '
                .'AND deleted_at IS NULL) pw_tier) < ?',
                [$this->event_id, $this->ticket_category_id, self::MAX_PER_TIER]
            );
        }

        $restored = $query->update(['deleted_at' => null, 'updated_at' => now()]);
        $this->refresh();
        if ($restored === 1) {
            // Conditional update bypasses Eloquent events; fire
            // 'restored' so the observer audit log still runs.
            $this->fireModelEvent('restored', false);
        }

        return $restored === 1 || ! $this->trashed();
    }

    public static function newFactory()
    {
        return \Database\Factories\PricingWindowFactory::new();
    }
}

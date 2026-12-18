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

    public static function newFactory()
    {
        return \Database\Factories\PricingWindowFactory::new();
    }
}

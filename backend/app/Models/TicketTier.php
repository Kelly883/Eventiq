<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\SoftDeletes;
use Carbon\Carbon;

class TicketTier extends Model
{
    use HasFactory, SoftDeletes;

    /**
     * Correct replacement for the broken Event::ticketTiers() ->touch()
     * call removed above: saving a tier now properly touches its parent
     * event's updated_at via Eloquent's own touches mechanism, instead of
     * the parent relationship definition doing it as a side effect of
     * being called at all.
     */
    protected $touches = ['event'];

    protected $fillable = [
        'event_id',
        'name',
        'description',
        'price',
        'min_purchase',
        'max_purchase',
        'early_bird_price',
        'early_bird_end_date',
        'is_active',
        'quantity',
        'sales_start_date',
        'sales_end_date',
        'benefits_description',
        'tier_image_url',
        'max_per_customer',
        'tier_order',
        'status',
        'currency',
        'voucher_code',
        'sales_channel',
        'published_at',
        'created_by',
        'updated_by',
        'sold_count',
        'is_visible',
        'is_sold_out',
        'allow_repurchase',
    ];

    protected $casts = [
        'price' => 'decimal:2',
        'early_bird_price' => 'decimal:2',
        'is_active' => 'boolean',
        'is_visible' => 'boolean',
        'is_sold_out' => 'boolean',
        'allow_repurchase' => 'boolean',
        'sales_start_date' => 'datetime',
        'sales_end_date' => 'datetime',
        'early_bird_end_date' => 'datetime',
        'published_at' => 'datetime',
        'min_purchase' => 'integer',
        'max_purchase' => 'integer',
        'quantity' => 'integer',
        'max_per_customer' => 'integer',
        'tier_order' => 'integer',
        'sold_count' => 'integer',
    ];

    protected $appends = [
        'available_count',
    ];

    protected static function booted(): void
    {
        static::saving(function (TicketTier $tier) {
            if ($tier->quantity !== null && $tier->sold_count > $tier->quantity) {
                throw new \InvalidArgumentException('Sold count cannot exceed quantity.');
            }

            if ($tier->price < 0) {
                throw new \InvalidArgumentException('Price must be greater than or equal to zero.');
            }

            if ($tier->early_bird_price !== null && $tier->early_bird_price >= $tier->price) {
                throw new \InvalidArgumentException('Early bird price must be less than regular price.');
            }
        });
    }

    public function event(): BelongsTo
    {
        return $this->belongsTo(Event::class);
    }

    public function tickets(): \Illuminate\Database\Eloquent\Relations\HasMany
    {
        return $this->hasMany(\App\Features\Checkout\Models\Ticket::class, 'ticket_tier_id');
    }

    public function creator()
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    public function updater()
    {
        return $this->belongsTo(User::class, 'updated_by');
    }

    public function getAvailableCountAttribute(): ?int
    {
        if ($this->quantity === null) {
            return null;
        }

        return max(0, $this->quantity - ($this->sold_count ?? 0));
    }

    public function getRemainingQuantity(): ?int
    {
        if ($this->quantity === null) {
            return null;
        }

        return max(0, $this->quantity - ($this->sold_count ?? 0));
    }

    public function scopePublished($query)
    {
        return $query->where('status', 'published')->whereNotNull('published_at');
    }

    public function scopeActive($query)
    {
        return $query->where('is_active', true);
    }

    /**
     * Tiers an anonymous visitor may see: published, active and not
     * hidden. Draft/deactivated tier names and prices must never reach
     * public surfaces or influence a public lowest price.
     */
    public function scopePubliclyVisible($query)
    {
        return $query->where('status', 'published')
            ->where('is_active', true)
            ->where(function ($q) {
                $q->whereNull('is_visible')->orWhere('is_visible', true);
            });
    }

    /**
     * Audit #60 legacy eager loads: publicly visible tiers,
     * ranked per event and capped at 100 (the single-event
     * pricing endpoints' limit) via a correlated count, so a
     * legacy event with thousands of tiers cannot hydrate all of
     * them on every public list/detail request. An eager-load
     * LIMIT would truncate across events instead of per event.
     */
    public function scopePublicEager($query)
    {
        return $query->publiclyVisible()
            ->whereNull('ticket_tiers.deleted_at')
            ->whereRaw(
                '(SELECT COUNT(*) FROM ticket_tiers tt2 '
                .'WHERE tt2.event_id = ticket_tiers.event_id '
                ."AND tt2.status = 'published' AND tt2.is_active "
                .'AND (tt2.is_visible IS NULL OR tt2.is_visible) '
                .'AND tt2.deleted_at IS NULL '
                .'AND (COALESCE(tt2.tier_order, 0) < COALESCE(ticket_tiers.tier_order, 0) '
                .'OR (COALESCE(tt2.tier_order, 0) = COALESCE(ticket_tiers.tier_order, 0) '
                .'AND tt2.id < ticket_tiers.id))) < 100'
            )
            ->orderBy('ticket_tiers.tier_order')
            ->orderBy('ticket_tiers.id');
    }

    public function scopeAvailable($query, ?\Carbon\Carbon $now = null)
    {
        $now = $now ?: now();

        return $query->where('is_active', true)
            ->where('status', 'published')
            ->where(function ($q) use ($now) {
                $q->whereNull('sales_start_date')
                  ->orWhere('sales_start_date', '<=', $now);
            })
            ->where(function ($q) use ($now) {
                $q->whereNull('sales_end_date')
                  ->orWhere('sales_end_date', '>=', $now);
            })
            ->where(function ($q) {
                $q->whereNull('quantity')
                  ->orWhereRaw('quantity > sold_count');
            });
    }

    public function scopeForEvent($query, $eventId)
    {
        return $query->where('event_id', $eventId);
    }

    public function scopeOrdered($query)
    {
        return $query->orderBy('tier_order')->orderBy('sales_start_date');
    }

    public function isEarlyBirdActive(?\Carbon\Carbon $now = null): bool
    {
        $now = $now ?: now();

        return $this->early_bird_price !== null
            && $this->early_bird_end_date !== null
            && $now->isBefore($this->early_bird_end_date);
    }

    public function pricingWindows()
    {
        return $this->hasMany(\App\Features\Pricing\Models\PricingWindow::class, 'ticket_category_id');
    }

    /**
     * Price a buyer is shown and charged for one ticket right now:
     * active pricing window > early-bird > base. Delegates to
     * EffectivePricingService so every display surface (tier/event
     * resources, public pricing) matches checkout. Checkout quotes the
     * full line quantity, so a window with less remaining than the line
     * quantity re-prices the whole line to the next applicable price.
     */
    public function getEffectivePrice(?\Carbon\Carbon $now = null): float
    {
        if (! $this->exists) {
            return $this->isEarlyBirdActive($now) ? (float) $this->early_bird_price : (float) $this->price;
        }

        return app(\App\Features\Pricing\Services\EffectivePricingService::class)
            ->resolve($this, 1, $now)['price'];
    }

    public function isAvailable(?\Carbon\Carbon $now = null): bool
    {
        $now = $now ?: now();

        // A deactivated or unpublished tier is never available, whatever
        // its sales window/quantity say -- otherwise it sets the public
        // lowest price for an event nobody can buy it on.
        if (! $this->is_active || $this->status !== 'published' || $this->is_visible === false) {
            return false;
        }

        if ($this->sales_start_date && $now->isBefore($this->sales_start_date)) {
            return false;
        }

        if ($this->sales_end_date && $now->isAfter($this->sales_end_date)) {
            return false;
        }

        if ($this->quantity !== null && $this->sold_count >= $this->quantity) {
            return false;
        }

        return true;
    }
}

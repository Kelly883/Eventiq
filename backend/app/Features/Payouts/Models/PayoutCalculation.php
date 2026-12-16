<?php

namespace App\Features\Payouts\Models;

use App\Models\Organizer;
use App\Models\User;
use Database\Factories\PayoutCalculationFactory;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Str;
use RuntimeException;

/**
 * Immutable settlement calculation. Append-only is enforced by model
 * events AND database triggers (migration 000003). Corrections are
 * new rows pointing supersedes_id at the row they replace; the old
 * row is never touched (triggers make flipping is_current
 * impossible), so "current" is derived: the row nothing supersedes.
 * is_current marks the originally-current row and carries a partial
 * unique index so a payout can never gain a second original.
 */
class PayoutCalculation extends Model
{
    use HasFactory;

    protected static function newFactory(): Factory
    {
        return PayoutCalculationFactory::new();
    }

    public $incrementing = false;
    protected $keyType = 'string';

    protected static function boot()
    {
        parent::boot();

        static::creating(function ($model) {
            if (empty($model->{$model->getKeyName()})) {
                $model->{$model->getKeyName()} = (string) Str::uuid();
            }
        });

        static::updating(function ($model) {
            throw new RuntimeException('payout_calculations is append-only and cannot be updated.');
        });

        static::deleting(function ($model) {
            throw new RuntimeException('payout_calculations is append-only and cannot be deleted.');
        });
    }

    protected $fillable = [
        'payout_id',
        'organizer_id',
        'settlement_period_start_date',
        'settlement_period_end_date',
        'event_ids',
        'order_ids',
        'refund_request_ids',
        'total_order_count',
        'total_tickets_sold',
        'total_refunds_processed',
        'calculation_details',
        'calculated_at',
        'calculated_by',
        'calculated_by_user_id',
        'supersedes_id',
        'is_current',
    ];

    protected $casts = [
        'event_ids' => 'array',
        'order_ids' => 'array',
        'refund_request_ids' => 'array',
        'calculation_details' => 'array',
        'calculated_at' => 'datetime',
        'settlement_period_start_date' => 'datetime',
        'settlement_period_end_date' => 'datetime',
        'is_current' => 'boolean',
        'total_order_count' => 'integer',
        'total_tickets_sold' => 'integer',
        'total_refunds_processed' => 'integer',
    ];

    public function payout(): BelongsTo
    {
        return $this->belongsTo(Payout::class);
    }

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }

    public function items(): HasMany
    {
        return $this->hasMany(PayoutCalculationItem::class, 'payout_calculation_id');
    }

    public function supersedes(): BelongsTo
    {
        return $this->belongsTo(self::class, 'supersedes_id');
    }

    public function calculatedByUser(): BelongsTo
    {
        return $this->belongsTo(User::class, 'calculated_by_user_id');
    }

    public function scopeCurrent($query)
    {
        return $query->whereNotExists(function ($sub) {
            $sub->selectRaw('1')
                ->from('payout_calculations as superseding')
                ->whereColumn('superseding.supersedes_id', 'payout_calculations.id');
        });
    }

    public function getCalculationSummary(): array
    {
        return [
            'total_orders' => $this->total_order_count,
            'total_tickets' => $this->total_tickets_sold,
            'total_refunds' => $this->total_refunds_processed,
            'events' => $this->event_ids ?? [],
            'orders' => $this->order_ids ?? [],
            'refunds' => $this->refund_request_ids ?? [],
            'details' => $this->calculation_details ?? [],
        ];
    }
}

<?php

namespace App\Features\Payouts\Models;

use Database\Factories\PayoutCalculationItemFactory;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Str;
use RuntimeException;

/** Immutable line item of a PayoutCalculation (append-only). */
class PayoutCalculationItem extends Model
{
    use HasFactory;

    protected static function newFactory(): Factory
    {
        return PayoutCalculationItemFactory::new();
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
            throw new RuntimeException('payout_calculation_items is append-only and cannot be updated.');
        });

        static::deleting(function ($model) {
            throw new RuntimeException('payout_calculation_items is append-only and cannot be deleted.');
        });
    }

    protected $fillable = [
        'payout_calculation_id',
        'event_id',
        'order_id',
        'refund_request_id',
        'gross_amount',
        'commission_amount',
        'processing_fee_amount',
        'tax_withholding_amount',
        'net_amount',
        'item_details',
    ];

    protected $casts = [
        'gross_amount' => 'decimal:2',
        'commission_amount' => 'decimal:2',
        'processing_fee_amount' => 'decimal:2',
        'tax_withholding_amount' => 'decimal:2',
        'net_amount' => 'decimal:2',
        'item_details' => 'array',
    ];

    public function payoutCalculation(): BelongsTo
    {
        return $this->belongsTo(PayoutCalculation::class);
    }

    public function calculation(): BelongsTo
    {
        return $this->payoutCalculation();
    }

    public function event(): BelongsTo
    {
        return $this->belongsTo(\App\Models\Event::class);
    }

    public function order(): BelongsTo
    {
        return $this->belongsTo(\App\Features\Checkout\Models\Order::class);
    }

    public function refundRequest(): BelongsTo
    {
        return $this->belongsTo(\App\Features\Refunds\Models\RefundRequest::class);
    }
}

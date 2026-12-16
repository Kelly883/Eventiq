<?php

namespace App\Features\Payment\Models;

use App\Features\Payment\Enums\PaymentGateway;
use App\Features\Payment\Enums\PaymentStatus;
use App\Models\Organizer;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Str;

class OrganizerPayout extends Model
{
    use HasFactory;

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
    }

    protected $fillable = [
        'id',
        'organizer_id',
        'gateway',
        'reference',
        'gateway_transfer_id',
        'payout_idempotency_key',
        'status',
        'amount',
        'fees',
        'net_amount',
        'currency',
        'metadata',
        'paid_at',
        'failure_reason',
        'initiated_by',
        'approved_by',
        'approved_at',
        'settlement_id',
        'attempt_count',
        'last_attempt_at',
    ];

    protected $casts = [
        'gateway' => PaymentGateway::class,
        'status' => PaymentStatus::class,
        'amount' => 'decimal:2',
        'fees' => 'decimal:2',
        'net_amount' => 'decimal:2',
        'paid_at' => 'datetime',
        'approved_at' => 'datetime',
        'metadata' => 'array',
        'attempt_count' => 'integer',
        'last_attempt_at' => 'datetime',
    ];

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }

    public function initiator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'initiated_by');
    }

    public function approver(): BelongsTo
    {
        return $this->belongsTo(User::class, 'approved_by');
    }

    public function settlement(): BelongsTo
    {
        return $this->belongsTo(\App\Features\Payouts\Models\Payout::class, 'settlement_id');
    }

    public function scopeByGateway($query, string $gateway)
    {
        return $query->where('gateway', $gateway);
    }

    public function scopeCompleted($query)
    {
        return $query->where('status', PaymentStatus::SUCCESS);
    }

    public function scopeFailed($query)
    {
        return $query->where('status', PaymentStatus::FAILED);
    }

    public function isCompleted(): bool
    {
        return $this->status === PaymentStatus::SUCCESS;
    }

    public function isFailed(): bool
    {
        return $this->status === PaymentStatus::FAILED;
    }

    public function getAmountInMajorUnits(): float
    {
        return (float) $this->amount;
    }

    public function getNetAmountInMajorUnits(): float
    {
        return (float) $this->net_amount;
    }
}

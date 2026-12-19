<?php

namespace App\Features\Refunds\Models;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Refunds\Enums\RefundMethodEnum;
use App\Features\Refunds\Enums\RefundReasonEnum;
use App\Features\Refunds\Enums\RefundStatusEnum;
use App\Models\Event;
use App\Models\User;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Carbon;

class RefundRequest extends Model
{
    use HasFactory, HasUuids, SoftDeletes;

    public $incrementing = false;
    protected $keyType = 'string';

    protected $fillable = [
        'ticket_id', 'order_id', 'user_id', 'event_id', 'refund_policy_id', 'payment_id',
        'original_amount', 'refund_amount', 'refund_percentage', 'reason', 'explanation',
        'refund_method', 'status', 'rejection_reason', 'approved_by', 'approved_at',
        'processing_started_at', 'completed_at', 'payment_gateway_refund_id',
        'payment_gateway_response', 'appeal_count', 'last_appeal_at', 'reference_number',
        'expected_processing_days', 'idempotency_key', 'policy_version_id', 'requested_amount',
        'currency', 'guest_email', 'policy_snapshot', 'processing_attempts',
        'approved_amount', 'reviewed_at', 'reviewed_by', 'admin_notes',
    ];

    protected $casts = [
        'original_amount' => 'decimal:2',
        'refund_amount' => 'decimal:2',
        'requested_amount' => 'decimal:2',
        'approved_amount' => 'decimal:2',
        'refund_percentage' => 'decimal:2',
        'appeal_count' => 'integer',
        'processing_attempts' => 'integer',
        'expected_processing_days' => 'integer',
        'payment_gateway_response' => 'array',
        'policy_snapshot' => 'array',
        'status' => RefundStatusEnum::class,
        'reason' => RefundReasonEnum::class,
        'refund_method' => RefundMethodEnum::class,
        'approved_at' => 'datetime',
        'reviewed_at' => 'datetime',
        'processing_started_at' => 'datetime',
        'completed_at' => 'datetime',
        'last_appeal_at' => 'datetime',
    ];

    public function ticket(): BelongsTo { return $this->belongsTo(Ticket::class); }
    public function user(): BelongsTo { return $this->belongsTo(User::class); }
    public function order(): BelongsTo { return $this->belongsTo(Order::class); }
    public function event(): BelongsTo { return $this->belongsTo(Event::class); }
    public function refundPolicy(): BelongsTo { return $this->belongsTo(RefundPolicy::class, 'refund_policy_id'); }
    public function payment(): BelongsTo { return $this->belongsTo(Payment::class); }
    public function approver(): BelongsTo { return $this->belongsTo(User::class, 'approved_by'); }
    public function reviewer(): BelongsTo { return $this->belongsTo(User::class, 'reviewed_by'); }
    public function appeals(): HasMany { return $this->hasMany(RefundAppeal::class); }

    public function getFormattedAmountAttribute(): string
    {
        return $this->formatMoney($this->original_amount);
    }

    public function getFormattedRefundAmountAttribute(): string
    {
        return $this->formatMoney($this->approved_amount ?? $this->refund_amount);
    }

    private function formatMoney($amount): string
    {
        $currency = strtoupper($this->currency ?: 'NGN');
        $symbol = match ($currency) {
            'NGN' => '₦', 'USD' => '$', 'GBP' => '£', 'EUR' => '€',
            default => $currency . ' ',
        };
        return $symbol . number_format((float) ($amount ?? 0), 2);
    }

    public function getStatusBadgeColorAttribute(): string
    {
        return match ($this->status) {
            RefundStatusEnum::PENDING => 'amber',
            RefundStatusEnum::APPROVED, RefundStatusEnum::COMPLETED => 'green',
            RefundStatusEnum::REJECTED, RefundStatusEnum::FAILED => 'red',
            RefundStatusEnum::PROCESSING => 'blue',
            default => 'gray',
        };
    }

    public function getStatusLabelAttribute(): string
    {
        return ucfirst($this->status?->value ?? 'unknown');
    }

    public function appealDeadline(): ?Carbon
    {
        $rejectedAt = $this->reviewed_at ?? $this->updated_at;
        return $rejectedAt?->copy()->addDays((int) config('refunds.appeal_deadline_days', 14));
    }

    public function getIsEligibleForAppealAttribute(): bool
    {
        if ($this->status !== RefundStatusEnum::REJECTED) {
            return false;
        }
        if ($this->appeal_count >= (int) config('refunds.max_appeals', 3)) {
            return false;
        }
        $deadline = $this->appealDeadline();
        return $deadline === null || now()->lessThanOrEqualTo($deadline);
    }

    public function scopeForUser($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopeByStatus($query, RefundStatusEnum|string $status)
    {
        return $query->where('status', $status instanceof RefundStatusEnum ? $status->value : $status);
    }

    public function scopeByEvent($query, string|int $eventId)
    {
        return $query->where('event_id', $eventId);
    }

    public function scopeActive($query)
    {
        return $query->whereIn('status', RefundStatusEnum::activeValues());
    }

    public function scopePending($query)
    {
        return $query->where('status', RefundStatusEnum::PENDING->value);
    }

    public static function newFactory()
    {
        return \Database\Factories\RefundRequestFactory::new();
    }
}

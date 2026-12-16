<?php

namespace App\Features\Payouts\Models;

use App\Features\Payment\Models\OrganizerPayout;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Support\Money;
use App\Models\Organizer;
use App\Models\User;
use Carbon\Carbon;
use Database\Factories\PayoutFactory;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;
use Illuminate\Database\Eloquent\SoftDeletes;
use Illuminate\Support\Str;
use InvalidArgumentException;
use RuntimeException;

/**
 * Settlement ledger entry: what an organizer is owed for one period.
 * Transfer execution lives in Features\Payment\OrganizerPayout,
 * linked via organizer_payouts.settlement_id.
 */
class Payout extends Model
{
    use HasFactory, SoftDeletes;

    protected static function newFactory(): Factory
    {
        return PayoutFactory::new();
    }

    public $incrementing = false;
    protected $keyType = 'string';

    public const STATUS_PENDING = 'pending';
    public const STATUS_CALCULATED = 'calculated';
    public const STATUS_APPROVED = 'approved';
    public const STATUS_PROCESSING = 'processing';
    public const STATUS_COMPLETED = 'completed';
    public const STATUS_FAILED = 'failed';
    public const STATUS_CANCELLED = 'cancelled';

    protected static function boot()
    {
        parent::boot();

        static::creating(function ($model) {
            if (empty($model->{$model->getKeyName()})) {
                $model->{$model->getKeyName()} = (string) Str::uuid();
            }
            if (empty($model->idempotency_key)) {
                $model->idempotency_key = 'settlement:' . $model->id;
            }
        });

        static::saving(function ($model) {
            foreach (['gross_revenue', 'refunds_deducted', 'net_revenue', 'payout_amount'] as $field) {
                if ($model->{$field} !== null && Money::compare((string) $model->{$field}, '0') < 0) {
                    throw new InvalidArgumentException("{$field} cannot be negative.");
                }
            }
        });
    }

    /**
     * Status, amounts, approval and retry fields are deliberately NOT
     * mass-assignable: services set them explicitly via forceFill /
     * the markAs* transition methods.
     */
    protected $fillable = [
        'organizer_id',
        'settlement_policy_id',
        'settlement_period_start_date',
        'settlement_period_end_date',
        'currency',
        'payout_method',
        'payout_method_id',
        'payout_method_details',
        'policy_snapshot',
        'initiated_by',
    ];

    protected $casts = [
        'settlement_period_start_date' => 'datetime',
        'settlement_period_end_date' => 'datetime',
        'gross_revenue' => 'decimal:2',
        'refunds_deducted' => 'decimal:2',
        'net_revenue' => 'decimal:2',
        'platform_commission_percentage' => 'decimal:2',
        'platform_commission_amount' => 'decimal:2',
        'processing_fee_percentage' => 'decimal:2',
        'processing_fee_amount' => 'decimal:2',
        'tax_withholding_percentage' => 'decimal:2',
        'tax_withholding_amount' => 'decimal:2',
        'payout_amount' => 'decimal:2',
        'status' => PayoutStatus::class,
        'calculated_at' => 'datetime',
        'approved_at' => 'datetime',
        'processing_started_at' => 'datetime',
        'completed_at' => 'datetime',
        'cancelled_at' => 'datetime',
        'next_retry_at' => 'datetime',
        'payment_gateway_response' => 'array',
        'payout_method_details' => 'array',
        'policy_snapshot' => 'array',
        'retry_count' => 'integer',
    ];

    protected $attributes = [
        'status' => self::STATUS_PENDING,
        'currency' => 'NGN',
        'retry_count' => 0,
        'gross_revenue' => '0.00',
        'refunds_deducted' => '0.00',
        'net_revenue' => '0.00',
        'payout_amount' => '0.00',
    ];

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }

    public function settlementPolicy(): BelongsTo
    {
        return $this->belongsTo(SettlementPolicy::class);
    }

    public function approvedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'approved_by');
    }

    public function approver(): BelongsTo
    {
        return $this->approvedBy();
    }

    public function initiator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'initiated_by');
    }

    /**
     * The current immutable calculation: the row no other calculation
     * supersedes. (Append-only triggers prevent flipping is_current
     * on the old row, so currency is derived from the supersede chain;
     * is_current marks the originally-current row.)
     */
    public function calculation(): HasOne
    {
        return $this->hasOne(PayoutCalculation::class)
            ->whereNotExists(function ($query) {
                $query->selectRaw('1')
                    ->from('payout_calculations as superseding')
                    ->whereColumn('superseding.supersedes_id', 'payout_calculations.id');
            });
    }

    /** All calculations incl. superseded corrections (compat). */
    public function calculations(): HasMany
    {
        return $this->hasMany(PayoutCalculation::class);
    }

    /** Transfer execution record (Features\Payment). */
    public function transfer(): HasOne
    {
        return $this->hasOne(OrganizerPayout::class, 'settlement_id');
    }

    public function organizerPayout(): HasOne
    {
        return $this->transfer();
    }

    public function payoutMethod(): BelongsTo
    {
        return $this->belongsTo(OrganizerPayoutMethod::class, 'payout_method_id');
    }

    public function scopeByOrganizer($query, $organizerId)
    {
        return $query->where('organizer_id', $organizerId);
    }

    public function scopeByStatus($query, string|PayoutStatus $status)
    {
        return $query->where('status', $status instanceof PayoutStatus ? $status->value : $status);
    }

    /**
     * Periods starting within [start, end], end day inclusive.
     * (Start-of-period semantics: a period overlapping the range but
     * starting before it is not matched.)
     */
    public function scopeByDateRange($query, $startDate, $endDate)
    {
        return $query->whereBetween('settlement_period_start_date', [
            Carbon::parse($startDate)->startOfDay(),
            Carbon::parse($endDate)->endOfDay(),
        ]);
    }

    public function scopePending($query)
    {
        return $query->where('status', PayoutStatus::Pending->value);
    }

    public function scopeCalculated($query)
    {
        return $query->where('status', PayoutStatus::Calculated->value);
    }

    public function scopeApproved($query)
    {
        return $query->where('status', PayoutStatus::Approved->value);
    }

    public function scopeAwaitingProcessing($query)
    {
        return $query->where('status', PayoutStatus::Approved->value);
    }

    public function scopeCompleted($query)
    {
        return $query->where('status', PayoutStatus::Completed->value);
    }

    public function scopeFailed($query)
    {
        return $query->where('status', PayoutStatus::Failed->value);
    }

    public function scopeRetryable($query)
    {
        return $query->where('status', PayoutStatus::Failed->value)
            ->where(fn ($q) => $q->whereNull('next_retry_at')->orWhere('next_retry_at', '<=', now()));
    }

    public function scopeStaleProcessing($query, int $minutes = 60)
    {
        return $query->where('status', PayoutStatus::Processing->value)
            ->where('processing_started_at', '<', now()->subMinutes($minutes));
    }

    /** Totals grouped by status, decimal strings. */
    public static function totalsByStatus($query = null): array
    {
        $rows = ($query ?? static::query())
            ->selectRaw('status, COUNT(*) as count, COALESCE(SUM(payout_amount), 0) as total')
            ->groupBy('status')
            ->get();
        $out = [];
        foreach ($rows as $row) {
            $status = $row->status instanceof PayoutStatus ? $row->status->value : $row->status;
            $out[$status] = ['count' => (int) $row->count, 'total' => Money::normalize((string) $row->total)];
        }
        return $out;
    }

    public function isPending(): bool
    {
        return $this->status === PayoutStatus::Pending;
    }

    public function isCompleted(): bool
    {
        return $this->status === PayoutStatus::Completed;
    }

    public function isFailed(): bool
    {
        return $this->status === PayoutStatus::Failed;
    }

    public function maxRetries(): int
    {
        $snapshot = $this->policy_snapshot ?? [];
        return (int) ($snapshot['max_retries'] ?? $this->settlementPolicy?->max_retries ?? 3);
    }

    public function canRetry(): bool
    {
        return $this->isFailed()
            && $this->retry_count < $this->maxRetries()
            && ($this->next_retry_at === null || $this->next_retry_at->isPast());
    }

    private function transitionTo(PayoutStatus $to, array $extra = []): static
    {
        $from = $this->status instanceof PayoutStatus ? $this->status : PayoutStatus::from((string) $this->status);
        if (!$from->canTransitionTo($to)) {
            throw new RuntimeException("Payout cannot transition from {$from->value} to {$to->value}.");
        }
        $this->forceFill(array_merge(['status' => $to], $extra))->save();
        return $this;
    }

    public function markAsCalculated(): static
    {
        return $this->transitionTo(PayoutStatus::Calculated, ['calculated_at' => now()]);
    }

    public function markAsApproved(?string $approvedBy = null): static
    {
        return $this->transitionTo(PayoutStatus::Approved, [
            'approved_by' => $approvedBy,
            'approved_at' => now(),
        ]);
    }

    public function markAsProcessing(): static
    {
        return $this->transitionTo(PayoutStatus::Processing, ['processing_started_at' => now()]);
    }

    public function markAsCompleted(?string $gatewayPayoutId = null, ?array $gatewayResponse = null): static
    {
        return $this->transitionTo(PayoutStatus::Completed, [
            'completed_at' => now(),
            'payment_gateway_payout_id' => $gatewayPayoutId ?? $this->payment_gateway_payout_id,
            'payment_gateway_response' => $gatewayResponse ?? $this->payment_gateway_response,
            'failure_reason' => null,
            'next_retry_at' => null,
        ]);
    }

    public function markAsFailed(?string $reason = null): static
    {
        $retryCount = $this->retry_count + 1;
        $backoff = (float) (($this->policy_snapshot ?? [])['retry_backoff_multiplier']
            ?? $this->settlementPolicy?->retry_backoff_multiplier ?? 2);
        $delayMinutes = (int) round(15 * ($backoff ** max(0, $retryCount - 1)));

        return $this->transitionTo(PayoutStatus::Failed, [
            'failure_reason' => $reason,
            'retry_count' => $retryCount,
            'next_retry_at' => $retryCount < $this->maxRetries()
                ? now()->addMinutes($delayMinutes)
                : null,
        ]);
    }

    public function markAsCancelled(?string $reason = null): static
    {
        return $this->transitionTo(PayoutStatus::Cancelled, [
            'cancelled_at' => now(),
            'failure_reason' => $reason ?? $this->failure_reason,
        ]);
    }

    public function calculateNetAmount(): string
    {
        return Money::format($this->payout_amount, $this->currency ?? 'NGN');
    }

    public function getStatusBadgeColor(): string
    {
        return $this->status instanceof PayoutStatus ? $this->status->badgeColor() : 'gray';
    }

    public function getStatusLabel(): string
    {
        return $this->status instanceof PayoutStatus
            ? $this->status->label()
            : ucfirst((string) $this->status);
    }
}

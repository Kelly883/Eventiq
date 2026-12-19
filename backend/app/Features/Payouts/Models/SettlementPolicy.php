<?php

namespace App\Features\Payouts\Models;

use App\Features\Payouts\Support\Money;
use App\Models\Organizer;
use Database\Factories\SettlementPolicyFactory;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Str;

class SettlementPolicy extends Model
{
    use HasFactory;

    protected static function newFactory(): Factory
    {
        return SettlementPolicyFactory::new();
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
    }

    protected $fillable = [
        'organizer_tier',
        'organizer_id',
        'platform_commission_percentage',
        'processing_fee_percentage',
        'payout_frequency',
        'minimum_payout_threshold',
        'payout_hold_days',
        'requires_approval',
        'auto_approve_threshold',
        'max_retries',
        'retry_backoff_multiplier',
        'tax_withholding_percentage',
        'allowed_payout_methods',
        'is_active',
    ];

    protected $casts = [
        'platform_commission_percentage' => 'decimal:2',
        'processing_fee_percentage' => 'decimal:2',
        'minimum_payout_threshold' => 'decimal:2',
        'auto_approve_threshold' => 'decimal:2',
        'retry_backoff_multiplier' => 'decimal:3',
        'tax_withholding_percentage' => 'decimal:2',
        'allowed_payout_methods' => 'array',
        'requires_approval' => 'boolean',
        'is_active' => 'boolean',
        'payout_hold_days' => 'integer',
        'max_retries' => 'integer',
    ];

    protected $attributes = [
        'organizer_tier' => 'standard',
        'payout_frequency' => 'weekly',
        'requires_approval' => true,
        'is_active' => true,
        'max_retries' => 3,
    ];

    public const FREQUENCY_DAILY = 'daily';
    public const FREQUENCY_WEEKLY = 'weekly';
    public const FREQUENCY_BIWEEKLY = 'biweekly';
    public const FREQUENCY_MONTHLY = 'monthly';
    public const FREQUENCY_ON_DEMAND = 'on_demand';

    public function organizer(): BelongsTo
    {
        return $this->belongsTo(Organizer::class);
    }

    public function payouts(): HasMany
    {
        return $this->hasMany(Payout::class, 'settlement_policy_id');
    }

    public function scopeActive($query)
    {
        return $query->where('is_active', true);
    }

    public function scopeByTier($query, string $tier)
    {
        return $query->where('organizer_tier', $tier);
    }

    /**
     * Resolve the policy for an organizer: their own active policy
     * first, then the active tier policy (organizer_id null), then
     * any active 'standard' tier policy.
     */
    public static function resolveFor(Organizer $organizer): ?static
    {
        return static::active()->where('organizer_id', $organizer->id)->first()
            ?? static::active()->whereNull('organizer_id')
                ->where('organizer_tier', $organizer->tier ?? 'standard')->first()
            ?? static::active()->whereNull('organizer_id')
                ->where('organizer_tier', 'standard')->first();
    }

    /**
     * Auto-approval rules:
     * - inactive policy or non-positive amount: never;
     * - requires_approval = false: always;
     * - requires_approval with null threshold: never (manual only);
     * - otherwise amount <= threshold (boundary inclusive).
     */
    public function canAutoApprove(string|int|float $amount): bool
    {
        if (!$this->is_active || !Money::isPositive(Money::normalize($amount))) {
            return false;
        }
        if (!$this->requires_approval) {
            return true;
        }
        if ($this->auto_approve_threshold === null) {
            return false;
        }
        return Money::compare(Money::normalize($amount), (string) $this->auto_approve_threshold) <= 0;
    }

    /**
     * Effective commission %: the policy's own rate when set, else
     * the admin-managed platform setting
     * (payments.platform_commission_percentage). The column is
     * NOT NULL DEFAULT 0, so 0 is the "unset" sentinel — a policy
     * left at 0 inherits the platform rate the admin console sets.
     */
    public function effectiveCommissionPercentage(): float
    {
        $own = (float) ($this->platform_commission_percentage ?? 0);

        return $own > 0
            ? $own
            : \App\Features\admin\Support\PlatformSettings::commissionPercentage();
    }

    /** Decimal-string platform fee, rounded half-up to 2dp. */
    public function calculatePlatformFee(string|int|float $amount): string
    {
        return Money::percent(Money::normalize($amount), $this->effectiveCommissionPercentage());
    }

    public function meetsMinimumPayout(string|int|float $amount): bool
    {
        return Money::compare(Money::normalize($amount), (string) ($this->minimum_payout_threshold ?? 0)) >= 0;
    }

    public function snapshot(): array
    {
        return [
            'settlement_policy_id' => $this->id,
            'organizer_tier' => $this->organizer_tier,
            'platform_commission_percentage' => (string) $this->effectiveCommissionPercentage(),
            'processing_fee_percentage' => (string) $this->processing_fee_percentage,
            'tax_withholding_percentage' => $this->tax_withholding_percentage !== null
                ? (string) $this->tax_withholding_percentage : null,
            'payout_frequency' => $this->payout_frequency,
            'minimum_payout_threshold' => (string) $this->minimum_payout_threshold,
            'payout_hold_days' => $this->payout_hold_days,
            'requires_approval' => (bool) $this->requires_approval,
            'auto_approve_threshold' => $this->auto_approve_threshold !== null
                ? (string) $this->auto_approve_threshold : null,
            'max_retries' => $this->max_retries,
            'retry_backoff_multiplier' => (string) $this->retry_backoff_multiplier,
            'allowed_payout_methods' => $this->allowed_payout_methods,
        ];
    }

    public function getFrequencyLabel(): string
    {
        $labels = [
            self::FREQUENCY_DAILY => 'Daily',
            self::FREQUENCY_WEEKLY => 'Weekly',
            self::FREQUENCY_BIWEEKLY => 'Bi-weekly',
            self::FREQUENCY_MONTHLY => 'Monthly',
            self::FREQUENCY_ON_DEMAND => 'On Demand',
        ];

        return $labels[$this->payout_frequency] ?? $this->payout_frequency;
    }
}

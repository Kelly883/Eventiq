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
            // net_revenue / carry balances may be negative (clawback
            // period); gross, deductions, processing fee and the
            // payout itself may not. Commission and tax are computed
            // as a percentage of net_revenue, so in a clawback period
            // (refunds exceed gross) they are legitimately negative:
            // the platform reverses commission it took on the
            // refunded sale. A negative commission/tax is only valid
            // as that reversal — net must be negative and the reversal
            // may not exceed the negative net in magnitude.
            foreach ([
                'gross_revenue', 'refunds_deducted', 'payout_amount',
                'processing_fee_amount',
            ] as $field) {
                if ($model->{$field} !== null && Money::compare((string) $model->{$field}, '0') < 0) {
                    throw new InvalidArgumentException("{$field} cannot be negative.");
                }
            }
            foreach (['platform_commission_amount', 'tax_withholding_amount'] as $field) {
                if ($model->{$field} !== null && Money::compare((string) $model->{$field}, '0') < 0) {
                    $net = (string) ($model->net_revenue ?? '0');
                    if (Money::compare($net, '0') >= 0
                        || Money::compare((string) $model->{$field}, $net) < 0) {
                        throw new InvalidArgumentException(
                            "{$field} may only be negative as a clawback reversal bounded by negative net_revenue."
                        );
                    }
                }
            }

            // Direct saves must obey the same transition map as the
            // markAs* methods: forceFill(['status' => 'completed'])
            // on a pending payout must not bypass approval/processing.
            // Creation is exempt (factories/seeds may start terminal);
            // transitionTo() writes via the query builder, so it does
            // not re-enter here.
            if ($model->exists && $model->isDirty('status')) {
                $from = $model->getOriginal('status');
                $from = $from instanceof PayoutStatus ? $from : PayoutStatus::tryFrom((string) $from);
                $to = $model->status; // enum cast throws ValueError on bogus values
                if ($from !== null && $to instanceof PayoutStatus && $from !== $to
                    && ! $from->canTransitionTo($to)) {
                    throw new RuntimeException(
                        "Payout cannot transition from {$from->value} to {$to->value}."
                    );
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
        'fraud_override_at' => 'datetime',
        'balance_carry_applied' => 'decimal:2',
        'carry_forward_amount' => 'decimal:2',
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
     * Maker for maker-checker approval: the admin who created /
     * calculated this settlement, or null for system-generated
     * settlements (scheduled engine runs, where calculated_by names
     * a system actor and any admin approving is the checker).
     * Falls back to an `admin:<user-id>` calculated_by label so rows
     * written by a path that set the label but not the user id are
     * still maker-checked instead of treated as system-made.
     */
    public function makerId(): ?string
    {
        if ($this->initiated_by !== null) {
            return (string) $this->initiated_by;
        }
        $calculation = $this->calculation;
        if ($calculation?->calculated_by_user_id !== null) {
            return (string) $calculation->calculated_by_user_id;
        }
        $label = (string) ($calculation?->calculated_by ?? '');
        if (str_starts_with($label, 'admin:')) {
            $id = substr($label, strlen('admin:'));

            return $id !== '' ? $id : null;
        }

        return null;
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

    public function consumptions(): HasMany
    {
        return $this->hasMany(SettlementConsumption::class, 'payout_id');
    }

    /**
     * Deterministic gateway reference for this settlement: the same
     * reference is persisted before the first transfer attempt and
     * reused on every retry, so the gateway can dedupe/reconcile
     * instead of paying twice after a lost response.
     */
    public function gatewayReference(): string
    {
        if (! empty($this->gateway_reference)) {
            return $this->gateway_reference;
        }
        $reference = 'stl_' . substr(hash('sha256', 'settlement:' . $this->id), 0, 32);
        if ($this->exists && \Illuminate\Support\Facades\Schema::hasColumn('payouts', 'gateway_reference')) {
            \Illuminate\Support\Facades\DB::table('payouts')
                ->where('id', $this->id)->whereNull('gateway_reference')
                ->update(['gateway_reference' => $reference, 'updated_at' => now()]);
            $this->gateway_reference = $reference;
        }

        return $reference;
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
        return $query->orderBy('settlement_period_start_date')->orderBy('created_at')->orderBy('id')
            ->whereBetween('settlement_period_start_date', [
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
        // Conditional UPDATE: only the caller that still sees the
        // expected status wins; a concurrent transition affects 0
        // rows and is rejected instead of silently overwriting.
        $attributes = array_merge(['status' => $to->value, 'updated_at' => now()], $extra);
        foreach ($attributes as $key => $value) {
            if ($value instanceof \BackedEnum) {
                $attributes[$key] = $value->value;
            } elseif (is_array($value)) {
                $attributes[$key] = json_encode($value);
            } elseif ($value instanceof \DateTimeInterface) {
                $attributes[$key] = $value->format('Y-m-d H:i:s');
            }
        }
        $updated = \Illuminate\Support\Facades\DB::table('payouts')
            ->where('id', $this->id)
            ->where('status', $from->value)
            ->whereNull('deleted_at')
            ->update($attributes);
        if ($updated !== 1) {
            $current = static::query()->where('id', $this->id)->value('status');
            throw new RuntimeException(
                "Payout cannot transition from " . ($current instanceof PayoutStatus ? $current->value : (string) $current)
                . " to {$to->value} (concurrent change)."
            );
        }
        $this->forceFill(array_merge(['status' => $to], $extra));
        $this->syncOriginal();
        return $this;
    }

    public function markAsCalculated(): static
    {
        return $this->transitionTo(PayoutStatus::Calculated, ['calculated_at' => now()]);
    }

    public function markAsApproved(?string $approvedBy = null): static
    {
        // Maker-checker: whoever created/calculated a settlement can
        // never approve it. System auto-approval passes null.
        if ($approvedBy !== null) {
            $maker = $this->makerId();
            if ($maker !== null && $maker === (string) $approvedBy) {
                throw new RuntimeException(
                    'Maker-checker: the admin who created this settlement cannot approve it. Another admin must approve.'
                );
            }
        }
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
            // Audit #57 defense in depth: never persist a raw
            // gateway body / long account number as failure_reason.
            'failure_reason' => $reason === null ? null : substr(
                preg_replace_callback('/\d[\d\s-]{5,}\d/', fn ($m) => '***'.substr(preg_replace('/\D/', '', $m[0]), -4), $reason) ?? $reason,
                0, 500
            ),
            'retry_count' => $retryCount,
            'next_retry_at' => $retryCount < $this->maxRetries()
                ? now()->addMinutes($delayMinutes)
                : null,
        ]);
    }

    public function markAsCancelled(?string $reason = null): static
    {
        // Never release earnings for re-settlement while a gateway
        // transfer may have paid (or may still pay) them: cancelling
        // a payout whose transfer state is ambiguous is a double-pay
        // path. A failed transfer is reconciled against the gateway
        // first (outside any DB transaction); only a definitively
        // failed transfer may be cancelled/released.
        $transfer = $this->transfer()->first();
        if ($transfer) {
            $transferStatus = $transfer->status instanceof \BackedEnum
                ? $transfer->status->value : (string) $transfer->status;
            if ($transferStatus === 'failed') {
                $transfer = app(\App\Features\Payment\Services\PayoutService::class)
                    ->reconcileByReference($transfer);
                $transferStatus = $transfer->status instanceof \BackedEnum
                    ? $transfer->status->value : (string) $transfer->status;
            }
            if ($transferStatus !== 'failed') {
                throw new RuntimeException(
                    "Payout cannot be cancelled: its gateway transfer is '{$transferStatus}', "
                    .'not definitively failed. Reconcile the transfer before cancelling so '
                    .'released earnings cannot be paid twice.'
                );
            }
        }

        // Autocommit conditional claims, no DB::transaction +
        // lockForUpdate (aborts SQLSTATE 25P02 on the Neon pooler).
        // Same per-organizer lock as settlement generation:
        // releasing consumptions + reversing the carry delta must
        // not interleave with a settlement reading that carry.
        // (Gateway reconcile above stays outside.)
        //
        // Ordering: the status transition is the claim and lands
        // FIRST — releasing consumptions while the payout is still
        // payable would let the same earnings settle twice. The
        // release is idempotent (released_at IS NULL) and the
        // balance reversal is claimed exactly once via
        // balance_reversed_at, so a crash after the transition is
        // healed by calling markAsCancelled again on the cancelled
        // payout (repair path below), never by double-reversing.
        return \App\Features\Payouts\Services\SettlementService::withOrganizerLock(
            (int) $this->organizer_id,
            function () use ($reason) {
                // Re-check the transfer under the organizer lock so
                // a concurrent reconcile/completion cannot slip
                // between the guard above and the release.
                $transfer = $this->transfer()->first();
                if ($transfer) {
                    $transferStatus = $transfer->status instanceof \BackedEnum
                        ? $transfer->status->value : (string) $transfer->status;
                    if ($transferStatus !== 'failed') {
                        throw new RuntimeException(
                            "Payout cannot be cancelled: its gateway transfer is '{$transferStatus}', "
                            .'not definitively failed.'
                        );
                    }
                }

                $fresh = static::query()->whereKey($this->id)->first() ?? $this;
                if ($fresh->status === PayoutStatus::Cancelled
                    && $this->status === PayoutStatus::Cancelled) {
                    // Repair: a previous cancel claimed the
                    // transition but crashed before releasing /
                    // reversing. Finish idempotently. (A stale
                    // non-cancelled copy still loses below: someone
                    // else cancelled it meanwhile.)
                    $this->releaseConsumptionsAndReverseBalance(deltaMayHaveBeenApplied: true);

                    return $this;
                }

                // Conditional on the status THIS copy observed:
                // a stale copy loses instead of cancelling a
                // payout that has since been approved/processed.
                $wasPending = $this->status === PayoutStatus::Pending;
                $this->transitionTo(PayoutStatus::Cancelled, [
                    'cancelled_at' => now(),
                    'failure_reason' => $reason ?? $this->failure_reason,
                ]);
                // A still-Pending payout is an interrupted creation:
                // its delta was applied only if balance_applied_at
                // was stamped. A Calculated+ payout completed
                // creation, so its delta was applied (legacy rows
                // predate the stamp; migration backfills them).
                $this->releaseConsumptionsAndReverseBalance(
                    deltaMayHaveBeenApplied: ! $wasPending
                        || $this->balance_applied_at !== null
                        || ! \Illuminate\Support\Facades\Schema::hasColumn('payouts', 'balance_applied_at')
                );

                return $this;
            }
        );
    }

    /**
     * Release settled items so the earnings can settle again, and
     * reverse the carry-balance delta exactly once. Only a delta
     * that was actually applied (balance_applied_at stamped at
     * creation; legacy rows without the column assumed applied)
     * is reversed, and the reversal itself is claimed by
     * conditional UPDATE on balance_reversed_at.
     */
    private function releaseConsumptionsAndReverseBalance(bool $deltaMayHaveBeenApplied): void
    {
        if (\Illuminate\Support\Facades\Schema::hasTable('settlement_consumptions')) {
            \Illuminate\Support\Facades\DB::table('settlement_consumptions')
                ->where('payout_id', $this->id)->whereNull('released_at')
                ->update(['released_at' => now(), 'updated_at' => now()]);
        }

        $details = $this->calculation?->calculation_details ?? [];
        $delta = $details['balance_delta'] ?? null;
        if ($delta === null || Money::compare((string) $delta, '0') === 0) {
            return;
        }

        if (\Illuminate\Support\Facades\Schema::hasColumn('payouts', 'balance_reversed_at')) {
            // Claim exactly once. When the delta was never applied
            // (interrupted creation), still stamp the claim so a
            // later repair call cannot reverse it then.
            $claimed = \Illuminate\Support\Facades\DB::table('payouts')
                ->where('id', $this->id)
                ->whereNull('balance_reversed_at')
                ->update(['balance_reversed_at' => now(), 'updated_at' => now()]);
            if ($claimed !== 1 || ! $deltaMayHaveBeenApplied) {
                return;
            }
        } elseif (! $deltaMayHaveBeenApplied) {
            return;
        }

        OrganizerBalance::adjust(
            (int) $this->organizer_id,
            $this->currency ?? 'NGN',
            Money::sub('0', (string) $delta),
        );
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

<?php

namespace App\Features\Fraud\Models;

use App\Models\User;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Models\Event;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Fraud event model - immutable audit trail (no soft deletes: the
 * deleted_at column was removed 2026_07_26 and hard deletes are
 * prevented by a database trigger; archive via is_archived).
 *
 * @property string $id
 * @property string $order_id
 * @property string $user_id
 * @property string|null $ticket_id
 * @property string|null $event_id
 * @property string $event_type
 * @property float $risk_score
 * @property string $risk_level
 * @property string $detection_method
 * @property array|null $fraud_factors
 * @property array|null $payment_details
 * @property array|null $velocity_metrics
 * @property array|null $device_info
 * @property array|null $duplicate_ticket_info
 * @property string|null $detected_at
 * @property string|null $first_check_in_at
 * @property string|null $first_check_in_by
 * @property string|null $second_check_in_at
 * @property string|null $second_check_in_by
 * @property string $status
 * @property string|null $reviewed_by
 * @property string|null $reviewed_by_id
 * @property string|null $reviewed_by_type
 * @property string|null $review_notes
 * @property string|null $reviewed_at
 * @property string|null $notes
 * @property string|null $session_id
 * @property string|null $ip_address
 * @property string|null $card_fingerprint
 * @property float|null $amount
 * @property string|null $currency
 * @property string|null $gateway_response_code
 * @property string|null $automated_action_taken
 * @property string|null $source
 * @property string|null $payment_intent_id
 * @property bool $chargeback_flag
 * @property string|null $authentication_method
 * @property \Carbon\Carbon $created_at
 * @property \Carbon\Carbon $updated_at
 * @property \Carbon\Carbon|null $deleted_at
 */
class FraudEvent extends Model
{
    use HasUuids, HasFactory;

    protected $table = 'fraud_events';

    /** Canonical review statuses exposed by the admin fraud API. */
    public const STATUSES = ['pending', 'approved', 'rejected', 'dismissed', 'escalated', 'auto_blocked'];

    /** Legacy stored statuses and their canonical equivalents. */
    public const LEGACY_STATUS_MAP = [
        'flagged' => 'pending',
        'reviewed' => 'pending',
        'confirmed_fraud' => 'rejected',
    ];

    /**
     * Stored statuses that hold check-in / delivery / payout / refund.
     * Approved and dismissed clear the hold; everything awaiting or
     * sustaining a fraud decision blocks.
     */
    public const BLOCKING_STATUSES = [
        'pending', 'flagged', 'reviewed', 'escalated', 'auto_blocked', 'rejected', 'confirmed_fraud',
    ];

    /** Score thresholds: one coherent score -> risk_level -> decision scale. */
    public const REVIEW_THRESHOLD = 40;   // >= : pending review (checkout proceeds, holds apply)
    public const BLOCK_THRESHOLD = 70;    // >= : auto_blocked (checkout refused)

    /**
     * Effective thresholds: admin settings fraud.review_threshold /
     * fraud.auto_block_threshold when set, else the constants.
     * Misconfiguration (review >= block, out of 0-100) falls back
     * to the constants — settings must never silently disable
     * fraud defence.
     *
     * @return array{review:int, block:int}
     */
    public static function thresholds(): array
    {
        $review = \App\Features\admin\Support\PlatformSettings::number(
            'fraud.review_threshold', self::REVIEW_THRESHOLD);
        $block = \App\Features\admin\Support\PlatformSettings::number(
            'fraud.auto_block_threshold', self::BLOCK_THRESHOLD);

        if ($review < 0 || $block > 100 || $review >= $block) {
            return ['review' => self::REVIEW_THRESHOLD, 'block' => self::BLOCK_THRESHOLD];
        }

        return ['review' => (int) round($review), 'block' => (int) round($block)];
    }

    public static function canonicalStatus(?string $status): string
    {
        return self::LEGACY_STATUS_MAP[$status] ?? ($status ?: 'pending');
    }

    /** Stored values that read as the given canonical status. */
    public static function storedStatusesFor(string $canonical): array
    {
        $stored = [$canonical];
        foreach (self::LEGACY_STATUS_MAP as $legacy => $mapped) {
            if ($mapped === $canonical) {
                $stored[] = $legacy;
            }
        }

        return $stored;
    }

    public static function riskLevelForScore(int $score): string
    {
        $t = self::thresholds();

        return match (true) {
            $score >= 90 => 'critical',
            $score >= $t['block'] => 'high',
            $score >= $t['review'] => 'medium',
            default => 'low',
        };
    }

    /** Inclusive [min, max] score range for a risk level (for filtering). */
    public static function scoreRangeForRiskLevel(string $level): array
    {
        $t = self::thresholds();

        return match ($level) {
            'critical' => [90, 100],
            'high' => [$t['block'], 89],
            'medium' => [$t['review'], $t['block'] - 1],
            default => [0, $t['review'] - 1],
        };
    }

    /** Decision for a score: approve | review (pending) | block (auto_blocked). */
    public static function decisionForScore(int $score): string
    {
        $t = self::thresholds();

        return match (true) {
            $score >= $t['block'] => 'block',
            $score >= $t['review'] => 'review',
            default => 'approve',
        };
    }

    public static function statusForDecision(string $decision): string
    {
        return match ($decision) {
            'block' => 'auto_blocked',
            'review' => 'pending',
            default => 'approved',
        };
    }

    public function canonicalStatusValue(): string
    {
        return self::canonicalStatus($this->status);
    }

    public function isBlocking(): bool
    {
        return in_array($this->status, self::BLOCKING_STATUSES, true);
    }

    public function scopeBlocking($query)
    {
        return $query->whereIn('status', self::BLOCKING_STATUSES);
    }

    /**
     * Normalize stored fraud_factors (legacy string codes or factor
     * objects) to the canonical shape: [{code, label, points}].
     */
    public function normalizedFactors(): array
    {
        $factors = is_array($this->fraud_factors) ? $this->fraud_factors : [];

        return array_values(array_map(function ($factor) {
            if (is_array($factor)) {
                $code = (string) ($factor['code'] ?? 'unknown');

                return [
                    'code' => $code,
                    'label' => (string) ($factor['label'] ?? self::factorLabel($code)),
                    'points' => isset($factor['points']) ? (int) $factor['points'] : null,
                ];
            }
            $code = (string) $factor;

            return ['code' => $code, 'label' => self::factorLabel($code), 'points' => null];
        }, $factors));
    }

    public static function factorLabel(string $code): string
    {
        return match ($code) {
            'new_user' => 'New account (< 24h)',
            'high_value' => 'High-value order',
            'very_high_value' => 'Very high-value order',
            'multiple_orders' => 'Multiple orders in a short window',
            'velocity_exceeded' => 'Order velocity exceeded',
            'card_testing_suspected' => 'Card-testing pattern suspected',
            'ip_change' => 'IP differs from order history',
            'ip_limit_exceeded' => 'IP transaction limit exceeded',
            'device_limit_exceeded' => 'Device transaction limit exceeded',
            'suspicious_email_domain' => 'Suspicious email domain',
            'max_tickets_limit_exceeded' => 'Ticket count limit exceeded',
            'duplicate_ticket_detected' => 'Duplicate ticket QR detected',
            'sift_risk' => 'Sift risk score',
            default => ucfirst(str_replace('_', ' ', $code)),
        };
    }

    /**
     * Canonical admin alert shape. Relations user/order/reviewer should
     * be eager-loaded by the caller.
     */
    public function toAlertArray(): array
    {
        $score = (int) round((float) $this->risk_score);
        $order = $this->relationLoaded('order') ? $this->order : $this->order()->first();
        $user = $this->relationLoaded('user') ? $this->user : $this->user()->first();
        $reviewer = $this->relationLoaded('reviewer') ? $this->reviewer : $this->reviewer()->first();

        return [
            'id' => $this->id,
            'status' => $this->canonicalStatusValue(),
            'risk_level' => self::riskLevelForScore($score),
            'risk_score' => $score,
            'factors' => $this->normalizedFactors(),
            'user' => $user ? ['id' => $user->id, 'name' => $user->name, 'email' => $user->email] : null,
            'order' => $order ? [
                'id' => $order->id,
                'total' => (float) $order->total_amount,
                'currency' => $order->currency,
                'status' => $order->status,
                'reference' => $order->payment_intent_id,
            ] : null,
            'amount' => $this->amount !== null ? (float) $this->amount : null,
            'currency' => $this->currency,
            'gateway' => $this->payment_gateway,
            'transaction_reference' => $this->payment_intent_id,
            'event_type' => $this->fraud_type,
            'created_at' => $this->created_at?->toISOString(),
            'reviewed_by' => $reviewer ? ['id' => $reviewer->id, 'name' => $reviewer->name] : null,
            'reviewed_at' => $this->reviewed_at?->toISOString(),
            'review_note' => $this->review_notes,
            'velocity_metrics' => $this->velocity_metrics,
            'detection_method' => $this->detection_method,
            // PRD 202 review detail (admin-only surface): buyer/device and
            // payment-method context actually stored on the event. No card
            // number/last4 is stored, so none is invented here.
            'ip_address' => $this->ip_address,
            'device_fingerprint' => $this->device_fingerprint,
            'payment_method' => $this->payment_method,
            'card_country' => $this->card_country,
            'billing_country' => $this->billing_country,
        ];
    }

    protected $fillable = [
        'order_id',
        'user_id',
        'user_email',
        'ticket_id',
        'event_id',
        'fraud_type',
        'risk_score',
        'risk_level',
        'detection_method',
        'fraud_factors',
        'payment_details',
        'velocity_metrics',
        'device_info',
        'duplicate_ticket_info',
        'detected_at',
        'first_check_in_at',
        'first_check_in_by',
        'second_check_in_at',
        'second_check_in_by',
        'status',
        'reviewed_by',
        'review_notes',
        'reviewed_at',
        'notes',
        'session_id',
        'ip_address',
        'card_fingerprint',
        'amount',
        'currency',
        'gateway_response_code',
        'automated_action_taken',
        'source',
        'payment_intent_id',
        'chargeback_flag',
        'authentication_method',
        'card_country',
        'device_fingerprint',
        'payment_method',
        'payment_gateway',
        'user_orders_last_24h',
        'user_spend_last_24h',
        'user_agent',
        'referrer',
        'promo_code',
        'escalated_to',
        'escalated_at',
        'resolution',
        'evidence_snapshot',
        'is_archived',
        'archived_at',
        'order_total',
        'ticket_quantity',
        'billing_country',
        'billing_zip',
        'shipping_billing_match',
        'order_status',
        'device_type',
        'proxy_vpn_detected',
        'ip_reputation_score',
        'account_age_days',
    ];

    protected $casts = [
        'risk_score' => 'decimal:2',
        'fraud_factors' => 'array',
        'payment_details' => 'array',
        'velocity_metrics' => 'array',
        'device_info' => 'array',
        'duplicate_ticket_info' => 'array',
        'evidence_snapshot' => 'array',
        'amount' => 'decimal:2',
        'user_spend_last_24h' => 'decimal:2',
        'order_total' => 'decimal:2',
        'detected_at' => 'datetime',
        'first_check_in_at' => 'datetime',
        'second_check_in_at' => 'datetime',
        'reviewed_at' => 'datetime',
        'created_at' => 'datetime',
        'updated_at' => 'datetime',
        'escalated_at' => 'datetime',
        'archived_at' => 'datetime',
        'is_archived' => 'boolean',
        'shipping_billing_match' => 'boolean',
        'proxy_vpn_detected' => 'boolean',
        'chargeback_flag' => 'boolean',
    ];

    public function order(): BelongsTo
    {
        return $this->belongsTo(Order::class, 'order_id');
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class, 'user_id');
    }

    public function ticket(): BelongsTo
    {
        return $this->belongsTo(Ticket::class, 'ticket_id');
    }

    public function event(): BelongsTo
    {
        return $this->belongsTo(Event::class, 'event_id');
    }

    public function reviewer(): BelongsTo
    {
        return $this->belongsTo(User::class, 'reviewed_by');
    }

    /**
     * PRD name for reviewer(). The schema stores reviewed_by as a
     * plain user FK (no reviewed_by_type/id morph columns exist), so
     * this is a belongsTo, not the polymorphic relation the brief
     * sketched — morphTo() here would query nonexistent columns.
     */
    public function reviewedByUser(): BelongsTo
    {
        return $this->belongsTo(User::class, 'reviewed_by');
    }

    public function firstCheckInBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'first_check_in_by');
    }

    public function secondCheckInBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'second_check_in_by');
    }

    public function getRiskLevelBadgeColor(): string
    {
        return match (self::riskLevelForScore((int) round((float) $this->risk_score))) {
            'low' => 'green',
            'medium' => 'amber',
            'high', 'critical' => 'red',
            default => 'gray',
        };
    }

    public function getFormattedRiskScore(): string
    {
        return number_format((float) $this->risk_score, 2);
    }

    public function getReadableEventType(): string
    {
        return match ($this->fraud_type) {
            'duplicate_ticket_attempt' => 'Duplicate Ticket Attempt',
            'velocity_check_failed' => 'Velocity Check Failed',
            'payment_pattern_suspicious' => 'Suspicious Payment Pattern',
            'device_fingerprint_mismatch' => 'Device Fingerprint Mismatch',
            'geolocation_anomaly' => 'Geolocation Anomaly',
            'card_testing' => 'Card Testing',
            'high_risk_payment_method' => 'High Risk Payment Method',
            'duplicate_checkin' => 'Duplicate Check-in',
            'invalid_qr' => 'Invalid QR Code',
            'manual_override' => 'Manual Override',
            default => ucfirst(str_replace('_', ' ', $this->fraud_type)),
        };
    }

    public function getStatusBadgeColor(): string
    {
        return match ($this->canonicalStatusValue()) {
            'approved' => 'green',
            'dismissed' => 'gray',
            'pending', 'escalated' => 'amber',
            'rejected', 'auto_blocked' => 'red',
            default => 'gray',
        };
    }


    /**
     * Create a new factory instance for the model.
     */
    public static function newFactory()
    {
        return \Database\Factories\FraudEventFactory::new();
    }

    public function getStatusLabel(): string
    {
        return match ($this->canonicalStatusValue()) {
            'approved' => 'Approved',
            'pending' => 'Pending Review',
            'dismissed' => 'Dismissed',
            'escalated' => 'Escalated',
            'rejected' => 'Rejected',
            'auto_blocked' => 'Auto Blocked',
            default => ucfirst($this->canonicalStatusValue()),
        };
    }

    public function scopeFlagged($query)
    {
        return $query->whereIn('status', self::storedStatusesFor('pending'));
    }

    /** Events a reviewer has actually decided (legacy 'reviewed' rows
     *  canonicalize to pending, so key off reviewed_at, not status). */
    public function scopeReviewed($query)
    {
        return $query->whereNotNull('reviewed_at');
    }

    public function scopeApproved($query)
    {
        return $query->where('status', 'approved');
    }

    public function scopeRejected($query)
    {
        return $query->whereIn('status', self::storedStatusesFor('rejected'));
    }

    public function scopeAutoBlocked($query)
    {
        return $query->where('status', 'auto_blocked');
    }

    // Risk scopes key off risk_score, the canonical scale
    // (riskLevelForScore); the stored risk_level column may be stale.
    public function scopeHighRisk($query)
    {
        return $query->where('risk_score', '>=', self::thresholds()['block']);
    }

    public function scopeMediumRisk($query)
    {
        $t = self::thresholds();

        return $query->whereBetween('risk_score', [$t['review'], $t['block'] - 1]);
    }

    public function scopeLowRisk($query)
    {
        return $query->where('risk_score', '<', self::thresholds()['review']);
    }

    public function scopeCreatedInDateRange($query, $start, $end)
    {
        return $query->whereBetween('created_at', [$start, $end]);
    }

    public function scopeHighRiskScore($query, float $threshold)
    {
        return $query->where('risk_score', '>=', $threshold);
    }

    public function scopeRecent($query, int $days = 7)
    {
        return $query->where('created_at', '>=', now()->subDays($days));
    }

    /**
     * Scope a query to only include events with a given status.
     */
    public function scopeWhereStatus($query, string $status)
    {
        // Canonical status: legacy stored values (flagged/reviewed ->
        // pending, confirmed_fraud -> rejected) must match too, like
        // scopeFlagged()/scopeRejected() already do.
        return $query->whereIn('status', self::storedStatusesFor(self::canonicalStatus($status)));
    }

    /** PRD step 103 naming: filter by (canonical) status. */
    public function scopeByStatus($query, string $status)
    {
        return $query->whereStatus($status);
    }

    /** PRD step 103 naming: filter by minimum risk score. */
    public function scopeByRiskScore($query, float $score)
    {
        return $query->minRiskScore($score);
    }

    /**
     * Scope a query to only include events with a minimum risk score.
     */
    public function scopeMinRiskScore($query, float $score)
    {
        return $query->where('risk_score', '>=', $score);
    }

    /**
     * Scope a query to only include events within a date range.
     */
    public function scopeWhereCreatedBetween($query, $start, $end)
    {
        return $query->whereBetween('created_at', [$start, $end]);
    }

    /**
     * Scope a query to only include events of a specific type.
     */
    public function scopeOfType($query, string $eventType)
    {
        return $query->where('fraud_type', $eventType);
    }
}

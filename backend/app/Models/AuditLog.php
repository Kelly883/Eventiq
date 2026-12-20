<?php

namespace App\Models;

use App\Models\Concerns\HardenedAuditLog;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\MorphTo;
use Illuminate\Database\Eloquent\Relations\Relation;
use Illuminate\Database\Eloquent\SoftDeletes;

/**
 * Admin/prune view over audit_logs. Shared hardening (redaction, caps,
 * scopes, classification visibility, tags, maskSensitiveData) lives in
 * HardenedAuditLog, also used by the Compliance model.
 *
 * action/status/classification stay plain strings here (legacy values
 * readable); the Compliance model exposes tolerant enum casts.
 */
class AuditLog extends Model
{
    use HasFactory, SoftDeletes, HardenedAuditLog;

    public $incrementing = false;

    protected $keyType = 'string';

    protected static function newFactory(): \Database\Factories\AuditLogFactory
    {
        return \Database\Factories\AuditLogFactory::new();
    }

    protected static function boot()
    {
        parent::boot();

        Relation::morphMap([
            'user' => User::class,
            'event' => Event::class,
            'order' => \App\Features\Checkout\Models\Order::class,
            'payment' => \App\Features\Checkout\Models\Payment::class,
            'payout' => \App\Features\Payouts\Models\Payout::class,
        ]);

        static::creating(function ($model) {
            if (empty($model->{$model->getKeyName()})) {
                $model->{$model->getKeyName()} = (string) \Illuminate\Support\Str::uuid();
            }
        });
    }

    protected $fillable = [
        'user_id',
        'action',
        'target_type',
        'target_id',
        'target_name',
        'status',
        'ip_address',
        'source',
        'user_agent',
        'geolocation',
        'request_data',
        'response_data',
        'changed_fields',
        'error_message',
        'error_code',
        'compliance_classification',
        'retention_date',
        'retention_reason',
        'metadata',
        'description',
    ];

    protected $casts = [
        'geolocation' => 'array',
        'request_data' => 'array',
        'response_data' => 'array',
        'changed_fields' => 'array',
        'metadata' => 'array',
        'retention_date' => 'datetime',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /** The acting admin (alias of user(), PRD naming). */
    public function admin(): BelongsTo
    {
        return $this->belongsTo(User::class, 'user_id');
    }

    /**
     * The affected user, when the target is a user. Callers must check
     * target_type first: target_id is polymorphic, so for non-user
     * targets this relation can resolve to an unrelated user row.
     */
    public function targetUser(): BelongsTo
    {
        return $this->belongsTo(User::class, 'target_id');
    }

    public function target(): MorphTo
    {
        return $this->morphTo();
    }

    public function scopeWithRetentionExpired($query, $before = null)
    {
        $before = $before ?? now();

        return $query->where('retention_date', '<', $before);
    }

    public function scopeGroupByAction($query)
    {
        // Single-quoted literals: double quotes are identifiers on Postgres.
        return $query->selectRaw("action, COUNT(*) as count, SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) as success_count, SUM(CASE WHEN status = 'failure' THEN 1 ELSE 0 END) as failure_count")
            ->groupBy('action');
    }

    public function getStatusBadgeColor(): string
    {
        return match ($this->status) {
            'success' => 'green',
            'failure' => 'red',
            'warning' => 'amber',
            default => 'gray',
        };
    }

    public function getStatusLabel(): string
    {
        return match ($this->status) {
            'success' => 'Success',
            'failure' => 'Failed',
            'warning' => 'Warning',
            default => ucfirst($this->status ?? ''),
        };
    }

    public function getActionLabel(): string
    {
        return match ($this->action) {
            'user_login' => 'User Login',
            'user_logout' => 'User Logout',
            'user_suspended' => 'User Suspended',
            'user_unsuspended' => 'User Unsuspended',
            'event_created' => 'Event Created',
            'event_approved' => 'Event Approved',
            'event_flagged' => 'Event Flagged',
            'event_unflagged' => 'Event Unflagged',
            'event_cancelled' => 'Event Cancelled',
            'payment_processed' => 'Payment Processed',
            'payment_refunded' => 'Payment Refunded',
            'refund.requested' => 'Refund Requested',
            'refund_approved' => 'Refund Approved',
            'refund_rejected' => 'Refund Rejected',
            'payout_approved' => 'Payout Approved',
            'payout_rejected' => 'Payout Rejected',
            'ticket_checked_in' => 'Ticket Checked In',
            'ticket_voided' => 'Ticket Voided',
            'ticket.purged' => 'Ticket Purged',
            'fraud_flagged' => 'Fraud Flagged',
            'fraud_approved' => 'Fraud Approved',
            'admin_setting_changed' => 'Admin Setting Changed',
            'user_permission_changed' => 'User Permission Changed',
            'data_export_requested' => 'Data Export Requested',
            'check_in' => 'Check In',
            default => ucfirst(str_replace(['_', '.'], ' ', (string) $this->action)),
        };
    }
}

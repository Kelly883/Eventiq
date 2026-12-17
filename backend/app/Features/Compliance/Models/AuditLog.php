<?php

namespace App\Features\Compliance\Models;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Compliance\Casts\TolerantEnumCast;
use App\Features\Compliance\Enums\AuditLogAction;
use App\Features\Compliance\Enums\AuditLogStatus;
use App\Features\Compliance\Enums\AuditLogTargetType;
use App\Features\Compliance\Enums\ComplianceClassification;
use App\Features\Payouts\Models\Payout;
use App\Features\Refunds\Models\RefundRequest;
use App\Features\Ticketing\Models\Ticket;
use App\Features\admin\Models\AdminSettings;
use App\Models\Concerns\HardenedAuditLog;
use App\Models\Event;
use App\Models\User;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\SoftDeletes;

/**
 * Compliance view over audit_logs (writer: AuditLogService/AuditLogger).
 * Shared hardening (redaction, caps, scopes, classification visibility,
 * tags, maskSensitiveData) lives in HardenedAuditLog, also used by
 * App\Models\AuditLog so the two models cannot diverge again.
 *
 * created_at/updated_at are deliberately NOT fillable (no backdating);
 * user_id is set by trusted callers only (service resolves it from the
 * auth context) and immutable after creation.
 */
class AuditLog extends Model
{
    use HasFactory, HasUuids, SoftDeletes, HardenedAuditLog;

    protected $table = 'audit_logs';

    protected static function newFactory(): \Database\Factories\ComplianceAuditLogFactory
    {
        return \Database\Factories\ComplianceAuditLogFactory::new();
    }

    protected $fillable = [
        'user_id',
        'action',
        'target_type',
        'target_id',
        'target_name',
        'description',
        'geolocation',
        'request_data',
        'response_data',
        'changed_fields',
        'status',
        'compliance_classification',
        'metadata',
        'ip_address',
        'user_agent',
        'source',
        'error_message',
        'error_code',
        'retention_reason',
        'retention_date',
    ];

    protected $casts = [
        // Tolerant: unknown/legacy values round-trip as strings instead
        // of throwing on read and poisoning list endpoints. Write-side
        // validation stays strict at the API/service boundary.
        'action' => TolerantEnumCast::class.':'.AuditLogAction::class,
        'target_type' => TolerantEnumCast::class.':'.AuditLogTargetType::class,
        'status' => TolerantEnumCast::class.':'.AuditLogStatus::class,
        'compliance_classification' => TolerantEnumCast::class.':'.ComplianceClassification::class,
        'geolocation' => 'array',
        'request_data' => 'array',
        'response_data' => 'array',
        'changed_fields' => 'array',
        'metadata' => 'array',
        'retention_date' => 'datetime',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class, 'user_id');
    }

    public function targetUser(): BelongsTo
    {
        return $this->belongsTo(User::class, 'target_id');
    }

    public function targetEvent(): BelongsTo
    {
        return $this->belongsTo(Event::class, 'target_id');
    }

    public function targetOrder(): BelongsTo
    {
        return $this->belongsTo(Order::class, 'target_id');
    }

    public function targetPayment(): BelongsTo
    {
        return $this->belongsTo(Payment::class, 'target_id');
    }

    public function targetPayout(): BelongsTo
    {
        return $this->belongsTo(Payout::class, 'target_id');
    }

    public function targetRefund(): BelongsTo
    {
        return $this->belongsTo(RefundRequest::class, 'target_id');
    }

    public function targetTicket(): BelongsTo
    {
        return $this->belongsTo(Ticket::class, 'target_id');
    }

    public function targetSetting(): BelongsTo
    {
        return $this->belongsTo(AdminSettings::class, 'target_id');
    }

    /**
     * Eager-load actor + typed targets. Prefer target_name snapshots
     * (AuditTargetNameResolver::fillMissing) for list rendering; this
     * remains for detail views that need the actual related models.
     * Only relations matching target types present should be loaded by
     * callers that care about query count.
     */
    public function scopeWithTargetDetails($query)
    {
        return $query->with([
            'user',
            'targetUser',
            'targetEvent',
            'targetOrder',
            'targetPayment',
            'targetPayout',
            'targetRefund',
            'targetTicket',
            'targetSetting',
        ]);
    }
}

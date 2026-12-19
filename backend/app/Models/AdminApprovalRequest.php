<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Maker-checker (four-eyes) request for destructive admin actions
 * that are not role grants (those keep AdminRoleRequest):
 * admin account creation, ticket purge, destructive setting
 * changes, role deletion, and cancelling an event with sales.
 *
 * The payload holds everything needed to execute on approval —
 * for admin accounts that is the bcrypt password HASH, never the
 * plain password. Requests expire; the requester can never approve
 * their own request.
 */
class AdminApprovalRequest extends Model
{
    use HasUuids;

    public $incrementing = false;
    protected $keyType = 'string';

    public const TYPE_ADMIN_ACCOUNT_CREATE = 'admin_account_create';
    public const TYPE_TICKET_PURGE = 'ticket_purge';
    public const TYPE_SETTING_CHANGE = 'setting_change';
    public const TYPE_ROLE_DELETE = 'role_delete';
    public const TYPE_EVENT_CANCEL = 'event_cancel';

    public const STATUS_PENDING = 'pending';
    public const STATUS_APPROVED = 'approved';
    public const STATUS_REJECTED = 'rejected';
    public const STATUS_EXPIRED = 'expired';

    protected $fillable = [
        'type', 'requester_id', 'target_type', 'target_id', 'payload',
        'reason', 'status', 'approved_by', 'resolved_at', 'expires_at',
    ];

    protected $casts = [
        'payload' => 'array',
        'resolved_at' => 'datetime',
        'expires_at' => 'datetime',
    ];

    /** Payload may contain a password hash — never serialize it. */
    protected $hidden = ['payload'];

    public function requester(): BelongsTo
    {
        return $this->belongsTo(User::class, 'requester_id');
    }

    public function approver(): BelongsTo
    {
        return $this->belongsTo(User::class, 'approved_by');
    }

    public function isPending(): bool
    {
        return $this->status === self::STATUS_PENDING;
    }

    public function isExpired(): bool
    {
        return $this->expires_at !== null && $this->expires_at->isPast();
    }

    /** Types whose checker must be a superadmin, not just an admin. */
    public function requiresSuperAdminApprover(): bool
    {
        return $this->type === self::TYPE_ADMIN_ACCOUNT_CREATE;
    }

    public function toPublicArray(): array
    {
        $payload = $this->payload ?? [];
        unset($payload['password_hash']);

        return [
            'id' => $this->id,
            'type' => $this->type,
            'status' => $this->status,
            'requesterId' => $this->requester_id,
            'targetType' => $this->target_type,
            'targetId' => $this->target_id,
            'payload' => $payload,
            'reason' => $this->reason,
            'approvedBy' => $this->approved_by,
            'resolvedAt' => $this->resolved_at?->toIso8601String(),
            'expiresAt' => $this->expires_at?->toIso8601String(),
            'createdAt' => $this->created_at?->toIso8601String(),
        ];
    }
}

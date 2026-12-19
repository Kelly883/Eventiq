<?php

namespace App\Features\Checkout\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Str;

class Ticket extends Model
{
    use HasFactory;

    /**
     * Tickets use UUID primary keys.
     */
    public $incrementing = false;

    /**
     * The primary key is a UUID string, not an auto-increment integer.
     */
    protected $keyType = 'string';

    /**
     * Boot the model to auto-generate UUIDs for new records.
     */
    protected static function boot(): void
    {
        parent::boot();

        static::creating(function (Ticket $ticket) {
            if (empty($ticket->{$ticket->getKeyName()})) {
                $ticket->{$ticket->getKeyName()} = (string) Str::uuid();
            }
        });

        static::updating(function (Ticket $ticket) {
            $originalCheckedInAt = $ticket->getOriginal('checked_in_at');
            if ($ticket->isDirty('checked_in_at') && $originalCheckedInAt !== null) {
                $ticket->forceFill([
                    'checked_in_at' => $originalCheckedInAt,
                ]);
            }
        });

        // Check-in confirmation inbox row on the transition into
        // checked-in, whichever door path did it (QR, manual, bulk,
        // offline sync). Deduped per ticket. Bulk query-builder
        // updates bypass model events and therefore this hook.
        static::updated(function (Ticket $ticket) {
            $becameCheckedIn = ($ticket->wasChanged('checked_in') && $ticket->checked_in)
                || ($ticket->wasChanged('status') && $ticket->status === 'checked_in');
            if ($becameCheckedIn && $ticket->user_id) {
                $eventTitle = $ticket->event?->title;
                app(\App\Features\Notifications\Services\InboxNotificationService::class)->notify(
                    (string) $ticket->user_id,
                    'check_in_confirmation',
                    'Checked in',
                    $eventTitle ? "You're checked in for {$eventTitle}." : "You're checked in.",
                    ['ticket_id' => $ticket->id, 'event_id' => $ticket->event_id, 'url' => '/my-tickets'],
                    dedupeKey: 'check_in:' . $ticket->id,
                    category: 'checkin',
                );
            }
        });
    }

    protected $fillable = [
        'order_id',
        'event_id',
        'user_id',
        'ticket_tier_id',
        'ticket_id',
        'attendee_name',
        'attendee_email',
        'tier',
        'status',
        'refund_status',
        'qr_code_data',
        'qr_code_secret',
        'qr_code_generated_at',
        'qr_code_expires_at',
        'checked_in',
        'checked_in_at',
        'device_checked_in_at',
        'device_scan_id',
        'checked_in_by',
        'qr_code_scanned_count',
        'last_qr_scan_at',
        'qr_nonce',
        'sync_status',
    ];

    protected $casts = [
        'checked_in' => 'boolean',
        'checked_in_at' => 'datetime',
        'device_checked_in_at' => 'datetime',
        'qr_code_generated_at' => 'datetime',
        'qr_code_expires_at' => 'datetime',
        'last_qr_scan_at' => 'datetime',
        'qr_code_scanned_count' => 'integer',
    ];

    public const CREATED_AT = 'created_at';
    public const UPDATED_AT = 'updated_at';

    public function order(): BelongsTo
    {
        return $this->belongsTo(Order::class);
    }

    public function event(): BelongsTo
    {
        return $this->belongsTo(\App\Models\Event::class);
    }

    public function ticketTier(): BelongsTo
    {
        return $this->belongsTo(\App\Models\TicketTier::class);
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(\App\Models\User::class);
    }

    /**
     * Get the staff member who checked in this ticket.
     */
    public function checkedInBy(): BelongsTo
    {
        return $this->belongsTo(\App\Models\User::class, 'checked_in_by');
    }

    public function isValid(): bool
    {
        return $this->status === 'valid';
    }

    public function canBeUsed(): bool
    {
        return $this->isValid() && !$this->isQrExpired() && !$this->isCheckedIn();
    }

    /**
     * The staff QR check-in verification endpoint this ticket's QR code
     * is verified against (POST /api/check-in/qr). Exposed on ticket
     * payloads so clients never hard-code a divergent verify URL.
     */
    public function qrVerifyUrl(): string
    {
        return rtrim((string) config('app.url'), '/') . '/api/check-in/qr';
    }

    /**
     * Refund eligibility as enforced by RefundService's status gate:
     * only a valid, not-checked-in ticket may start a refund request
     * (event refund policy then decides amount/approval).
     *
     * @return array{eligible: bool, reason: ?string, status: ?string, refund_status: ?string}
     */
    public function refundEligibility(): array
    {
        $reason = match (true) {
            $this->status !== 'valid' => 'Ticket is not valid (status: ' . $this->status . ').',
            (bool) $this->checked_in => 'Ticket has already been checked in.',
            default => null,
        };

        return [
            'eligible' => $reason === null,
            'reason' => $reason,
            'status' => $this->status,
            'refund_status' => $this->refund_status ?? null,
        ];
    }

    public function scopeForUser($query, string $userId)
    {
        return $query->where('user_id', $userId);
    }

    public function scopeNotCheckedIn($query)
    {
        return $query->whereNull('checked_in_at');
    }

    public function scopeByEvent($query, string $eventId)
    {
        return $query->where('event_id', $eventId);
    }

    public function fraudEvents(): HasMany
    {
        return $this->hasMany(\App\Features\Fraud\Models\FraudEvent::class, 'ticket_id');
    }

    public function refundRequests(): HasMany
    {
        return $this->hasMany(\App\Features\Refunds\Models\RefundRequest::class);
    }

    public function scopeWithFraudEvents($query)
    {
        return $query->with('fraudEvents');
    }

    public function canCheckIn(): bool
    {
        if ($this->id === null || $this->status !== 'valid') {
            return false;
        }

        return !$this->fraudEvents()
            ->where('fraud_type', 'duplicate_checkin')
            ->exists();
    }

    public function hasDuplicateFraudCheck(): bool
    {
        return $this->fraudEvents()
            ->where('fraud_type', 'duplicate_checkin')
            ->exists();
    }

    public function isQrExpired(): bool
    {
        return $this->qr_code_expires_at !== null && now()->greaterThan($this->qr_code_expires_at);
    }

    public function isExpiringSoon(int $minutes = 5): bool
    {
        if ($this->qr_code_expires_at === null) {
            return false;
        }

        return now()->addMinutes($minutes)->greaterThanOrEqualTo($this->qr_code_expires_at);
    }

    public function isCheckedIn(): bool
    {
        return $this->checked_in_at !== null;
    }

    public function isVoid(): bool
    {
        return $this->status === 'void';
    }

    public function getQrStatus(): string
    {
        if ($this->isVoid()) {
            return 'void';
        }

        if ($this->isCheckedIn()) {
            return 'checked_in';
        }

        if ($this->qr_code_expires_at !== null && $this->isQrExpired()) {
            return 'expired';
        }

        if (in_array($this->status, ['fraud_flagged', 'suspicious'], true)) {
            return 'fraud_flagged';
        }

        return 'valid';
    }

    public function incrementScanCount(): void
    {
        \Illuminate\Support\Facades\DB::table($this->getTable())
            ->where('id', $this->id)
            ->increment('qr_code_scanned_count');
            
        \Illuminate\Support\Facades\DB::table($this->getTable())
            ->where('id', $this->id)
            ->update(['last_qr_scan_at' => now()]);

        $this->refresh();
    }

    /**
     * Safely retrieve the staff member who checked in this ticket.
     */
    public function getScannedByStaff(): ?\App\Models\User
    {
        return $this->checkedInBy;
    }
}

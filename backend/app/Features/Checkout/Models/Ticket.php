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
            // ticket_id is the human-facing unique code and NOT NULL
            // on Postgres (SQLite rebuilds made it nullable, hiding
            // creation paths that omitted it). Always mint one.
            if (empty($ticket->ticket_id)) {
                $ticket->ticket_id = 'TCK-' . Str::uuid();
            }
        });

        static::updating(function (Ticket $ticket) {
            // created_at is immutable after creation.
            if ($ticket->isDirty('created_at') && $ticket->getOriginal('created_at') !== null) {
                $ticket->forceFill(['created_at' => $ticket->getOriginal('created_at')]);
            }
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
                    ['ticket_id' => $ticket->id, 'event_id' => $ticket->event_id, 'event_title' => $eventTitle, 'url' => '/my-tickets'],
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

    /** Secret material never serializes (PRD step 288). */
    protected $hidden = ['qr_code_secret', 'qr_nonce'];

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
     * Resolve a ticket by UUID primary key or human code (TCK-/TKT-),
     * case-insensitively. Never compares a non-UUID code against the
     * uuid PK (Postgres would 500 on the cast, not miss).
     */
    public static function resolveByCode(string $identifier, array $with = []): ?static
    {
        $identifier = trim($identifier);
        if ($identifier === '') {
            return null;
        }

        if (Str::isUuid($identifier)) {
            $ticket = static::with($with)->whereKey($identifier)->first();
            if ($ticket) {
                return $ticket;
            }
        }

        return static::with($with)
            ->whereRaw('LOWER(ticket_id) = ?', [Str::lower($identifier)])
            ->first();
    }

    /**
     * Fraud hold: a blocking fraud event on the ticket OR its order
     * (checkout risk checks are order-level). Uses eager-loaded
     * relations when present to stay N+1-free in list payloads.
     */
    /**
     * QR payload safe to expose to the ticket owner: withheld while
     * fraud-held and for any non-usable state (void/refunded/
     * purged/checked-in), matching wallet/resend hard blocks.
     */
    public function qrPayloadForOwner(): ?string
    {
        if ($this->status !== 'valid' || $this->checked_in || $this->fraudHeld()) {
            return null;
        }

        return $this->qr_code_data;
    }

    public function fraudHeld(): bool
    {
        $blocking = \App\Features\Fraud\Models\FraudEvent::BLOCKING_STATUSES;

        if ($this->relationLoaded('fraudEvents')) {
            if ($this->fraudEvents->contains(fn ($f) => in_array($f->status, $blocking, true))) {
                return true;
            }
            // Order-level holds are not in the ticket relation; only
            // skip the query when the caller eager-loaded them onto
            // the order as well.
            if (! $this->order_id || ($this->relationLoaded('order') && $this->order?->relationLoaded('fraudEvents'))) {
                return $this->order?->fraudEvents?->contains(
                    fn ($f) => in_array($f->status, $blocking, true)
                ) ?? false;
            }
        }

        return \App\Features\Fraud\Models\FraudEvent::query()
            ->where(function ($q) {
                $q->where('ticket_id', $this->id);
                if ($this->order_id) {
                    $q->orWhere('order_id', $this->order_id);
                }
            })
            ->whereIn('status', $blocking)
            ->exists();
    }

    /** Event end (end_datetime, falling back to start) has passed. */
    public function eventEnded(): bool
    {
        $event = $this->relationLoaded('event') ? $this->event : $this->event()->first();
        $end = $event?->end_datetime ?? $event?->start_datetime;

        return $end !== null && now()->greaterThan($end);
    }

    /**
     * Display status for attendee payloads: a still-valid ticket for
     * an event that has ended reads 'ended' (stored status is never
     * rewritten by the passage of time).
     */
    public function displayStatus(): ?string
    {
        if ($this->status === 'valid' && $this->eventEnded()) {
            return 'ended';
        }

        return $this->status;
    }

    /** Latest refund request (eager-loaded relation when available). */
    public function latestRefundRequest(): ?\App\Features\Refunds\Models\RefundRequest
    {
        if ($this->relationLoaded('refundRequests')) {
            return $this->refundRequests->sortByDesc('created_at')->first();
        }

        return $this->refundRequests()->latest('created_at')->first();
    }

    /**
     * Refund eligibility mirroring RefundService::requestRefund's
     * gates exactly, so the payload never promises a refund the
     * service would refuse: valid + not checked in, no blocking
     * fraud (ticket or order, last 30 days), no active refund
     * request, event not started unless policy allows post-start
     * refunds, and inside the policy refund window when set.
     * (Method/reason allowlists and per-user caps depend on the
     * request itself and stay service-side.)
     *
     * @return array{eligible: bool, reason: ?string, reason_code: ?string, status: ?string, refund_status: ?string, refund_request_id: ?string}
     */
    public function refundEligibility(?\App\Features\Refunds\Models\RefundPolicy $policy = null, bool $policyResolved = false): array
    {
        $latest = $this->latestRefundRequest();
        $refundStatus = $latest?->status?->value ?? $this->refund_status ?? null;

        $reason = null;
        $code = null;
        $event = $this->relationLoaded('event') ? $this->event : $this->event()->first();
        if (! $policyResolved) {
            $policy = $event
                ? \App\Features\Refunds\Models\RefundPolicy::where('event_id', $event->id)
                    ->where('is_active', true)->latest('created_at')->first()
                : null;
        }

        if ($this->status === 'void' || $this->status === 'purged') {
            [$reason, $code] = ['Ticket is void.', 'ticket_void'];
        } elseif ((bool) $this->checked_in || $this->status === 'checked_in') {
            [$reason, $code] = ['Ticket has already been checked in.', 'checked_in'];
        } elseif ($this->status !== 'valid') {
            [$reason, $code] = ['Ticket is not valid (status: ' . $this->status . ').', 'invalid_status'];
        } elseif ($latest && in_array($latest->status?->value, \App\Features\Refunds\Enums\RefundStatusEnum::activeValues(), true)) {
            [$reason, $code] = ['A refund request for this ticket is already in progress.', 'refund_in_progress'];
        } elseif ($this->fraudHeldWithinDays(30)) {
            [$reason, $code] = ['Ticket is under fraud investigation.', 'fraud_held'];
        } elseif ($event?->start_datetime && $event->start_datetime->isPast()
            && (! $policy || ! $policy->allow_refunds_after_event_start)) {
            [$reason, $code] = ['The event has already started and refunds are not allowed after the event begins.', 'event_started'];
        } elseif ($policy?->refund_window_days !== null && $this->orderCreatedAt()
            && now()->greaterThan($this->orderCreatedAt()->copy()->addDays((int) $policy->refund_window_days))) {
            [$reason, $code] = ["The refund window for this event ({$policy->refund_window_days} days from purchase) has closed.", 'refund_window_closed'];
        }

        return [
            'eligible' => $reason === null,
            'reason' => $reason,
            'reason_code' => $code,
            'status' => $this->status,
            'refund_status' => $refundStatus,
            'refund_request_id' => $latest?->id,
        ];
    }

    private function fraudHeldWithinDays(int $days): bool
    {
        $blocking = \App\Features\Fraud\Models\FraudEvent::BLOCKING_STATUSES;
        $cutoff = now()->subDays($days);

        if ($this->relationLoaded('fraudEvents')
            && $this->order_id
            && $this->relationLoaded('order')
            && $this->order?->relationLoaded('fraudEvents')) {
            return $this->fraudEvents->concat($this->order->fraudEvents)
                ->contains(fn ($f) => in_array($f->status, $blocking, true)
                    && $f->created_at && $f->created_at->greaterThan($cutoff));
        }

        return \App\Features\Fraud\Models\FraudEvent::query()
            ->where(function ($q) {
                $q->where('ticket_id', $this->id);
                if ($this->order_id) {
                    $q->orWhere('order_id', $this->order_id);
                }
            })
            ->whereIn('status', $blocking)
            ->where('created_at', '>', $cutoff)
            ->exists();
    }

    private function orderCreatedAt(): ?\Illuminate\Support\Carbon
    {
        if ($this->relationLoaded('order')) {
            return $this->order?->created_at;
        }

        return $this->order_id ? $this->order()->value('created_at') : null;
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
        if ($this->id === null || $this->status !== 'valid' || $this->checked_in) {
            return false;
        }

        return ! $this->fraudHeld();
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
        // Three writers set different markers (QR flow: checked_in_at,
        // offline/manual: checked_in flag, legacy: status); any counts.
        return $this->checked_in_at !== null
            || (bool) $this->checked_in
            || $this->status === 'checked_in';
    }

    public function isVoid(): bool
    {
        return $this->status === 'void';
    }

    public function getQrStatus(): string
    {
        if ($this->isVoid() || $this->status === 'purged') {
            return 'void';
        }

        if ($this->isCheckedIn()) {
            return 'checked_in';
        }

        if (in_array($this->status, ['fraud_flagged', 'suspicious'], true)
            || ($this->id !== null && $this->fraudHeld())) {
            return 'fraud_flagged';
        }

        if ($this->isQrExpired()) {
            return 'expired';
        }

        return 'valid';
    }

    public function incrementScanCount(): void
    {
        if (! $this->exists) {
            $this->qr_code_scanned_count = (int) $this->qr_code_scanned_count + 1;
            $this->last_qr_scan_at = now();

            return;
        }
        // Single atomic UPDATE (count + timestamp together).
        $this->increment('qr_code_scanned_count', 1, ['last_qr_scan_at' => now()]);
    }

    public function deliveryEvents(): HasMany
    {
        return $this->hasMany(\App\Features\Delivery\Models\DeliveryEvent::class, 'ticket_id');
    }

    /** Latest delivery attempt (eager-loaded relation when available). */
    public function latestDeliveryEvent(): ?\App\Features\Delivery\Models\DeliveryEvent
    {
        if ($this->relationLoaded('deliveryEvents')) {
            return $this->deliveryEvents->sortByDesc('created_at')->first();
        }
        if ($this->id === null) {
            return null;
        }

        return $this->deliveryEvents()->latest('created_at')->first();
    }

    public function getDeliveryStatusAttribute(): ?string
    {
        return $this->latestDeliveryEvent()?->status;
    }

    public function getDeliveryMethodAttribute(): ?string
    {
        return $this->latestDeliveryEvent()?->channel;
    }

    public function getDeliveryTimestampAttribute(): ?string
    {
        $latest = $this->latestDeliveryEvent();

        return ($latest?->delivered_at ?? $latest?->created_at)?->toIso8601String();
    }

    /**
     * Safely retrieve the staff member who checked in this ticket.
     */
    public function getScannedByStaff(): ?\App\Models\User
    {
        return $this->checkedInBy;
    }
}

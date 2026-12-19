<?php

namespace App\Features\CheckIn\Models;

use App\Models\User;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class CheckIn extends Model
{
    use HasFactory;

    /**
     * The table associated with the model.
     */
    protected $table = 'check_ins';

    protected static function booted(): void
    {
        static::creating(function (CheckIn $checkIn) {
            // event_id is NOT NULL; derive it from the ticket when a
            // caller only supplies ticket_id (SQLite rebuilds made
            // the column nullable and hid the omission).
            // (SQLite schema drift: check_ins there has no event_id
            // column at all, so only derive where the column exists.)
            if (empty($checkIn->event_id) && ! empty($checkIn->ticket_id)
                && \Illuminate\Support\Facades\Schema::hasColumn('check_ins', 'event_id')
                && \App\Support\IdGuard::isUuid((string) $checkIn->ticket_id)) {
                $checkIn->event_id = \App\Features\Checkout\Models\Ticket::query()
                    ->whereKey($checkIn->ticket_id)
                    ->value('event_id');
            }
            $checkIn->checked_in_at ??= now();
        });
    }

    /**
     * The attributes that are mass assignable.
     */
    protected $fillable = [
        'ticket_id',
        'user_id',
        'event_id',
        'scanned_by',
        'status',
        'device_type',
        'device_id',
        'ip_address',
        'user_agent',
        'qr_verified',
        'failure_reason',
        'checked_in_at',
        'client_mutation_id',
    ];

    /**
     * The attributes that should be cast.
     */
    protected $casts = [
        'qr_verified' => 'boolean',
        'checked_in_at' => 'datetime',
    ];

    /**
     * Get the ticket that was checked in.
     */
    public function ticket(): BelongsTo
    {
        return $this->belongsTo(\App\Features\Checkout\Models\Ticket::class);
    }

    /**
     * Get the attendee who owns the ticket.
     */
    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /**
     * Get the event where the check-in occurred.
     */
    public function event(): BelongsTo
    {
        return $this->belongsTo(\App\Models\Event::class);
    }

    /**
     * Get the staff member or device that performed the scan.
     */
    public function scannedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'scanned_by');
    }
}

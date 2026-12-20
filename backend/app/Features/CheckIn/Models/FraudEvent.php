<?php

namespace App\Features\CheckIn\Models;

use App\Models\Event;
use App\Models\User;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

class FraudEvent extends Model
{
    use HasFactory, HasUuids;

    public $incrementing = false;

    protected $keyType = 'string';

    protected $table = 'fraud_events';

    /** fraud_events NOT NULL columns this narrow model must still set. */
    protected $attributes = [
        'status' => 'pending',
        'risk_score' => 0,
        'detection_method' => 'qr_validation',
    ];

    protected $fillable = [
        'status',
        'risk_score',
        'detection_method',
        'ticket_id',
        'event_id',
        'fraud_type',
        'detected_at',
        'first_check_in_at',
        'first_check_in_by',
        'second_check_in_at',
        'second_check_in_by',
        'risk_level',
        'notes',
    ];

    protected $casts = [
        'detected_at' => 'datetime',
        'first_check_in_at' => 'datetime',
        'second_check_in_at' => 'datetime',
    ];

    public function ticket(): BelongsTo
    {
        // Canonical ticket model; there is no CheckIn\Models\Ticket
        // (the unqualified name resolved to a nonexistent class).
        return $this->belongsTo(\App\Features\Checkout\Models\Ticket::class, 'ticket_id');
    }

    public function event(): BelongsTo
    {
        return $this->belongsTo(Event::class, 'event_id');
    }

    public function firstCheckInBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'first_check_in_by');
    }

    public function secondCheckInBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'second_check_in_by');
    }

    public function isDuplicate(): bool
    {
        return $this->fraud_type === 'duplicate_checkin';
    }
}

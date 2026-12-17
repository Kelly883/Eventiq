<?php

namespace App\Features\OfflineSync\Models;

use App\Features\Checkout\Models\Ticket;
use App\Models\Event;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Schema;

class OfflineTicketTombstone extends Model
{
    protected $table = 'offline_ticket_tombstones';

    public $timestamps = false;

    protected $fillable = [
        'ticket_id',
        'event_id',
        'organizer_user_id',
        'reason',
        'deleted_at',
        'created_at',
    ];

    protected $casts = [
        'deleted_at' => 'datetime',
        'created_at' => 'datetime',
    ];

    /**
     * Record a tombstone for a ticket. No-op when the table does not
     * exist yet (pre-migration deploys, hand-built test schemas).
     */
    public static function record(Ticket $ticket, string $reason, ?int $eventId = null): void
    {
        if (!Schema::hasTable('offline_ticket_tombstones')) {
            return;
        }

        $eventId ??= $ticket->event_id !== null ? (int) $ticket->event_id : null;

        $organizerUserId = null;
        if ($eventId !== null) {
            $organizerUserId = Event::withTrashed()
                ->where('events.id', $eventId)
                ->join('organizers', 'organizers.id', '=', 'events.organizer_id')
                ->value('organizers.user_id');
        }

        static::create([
            'ticket_id' => (string) $ticket->id,
            'event_id' => $eventId,
            'organizer_user_id' => $organizerUserId !== null ? (string) $organizerUserId : null,
            'reason' => $reason,
            'deleted_at' => now(),
            'created_at' => now(),
        ]);
    }
}

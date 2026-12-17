<?php

namespace App\Observers;

use App\Features\Checkout\Models\Ticket;
use App\Features\OfflineSync\Models\OfflineTicketTombstone;
use App\Models\Event;
use App\Models\Organizer;
use App\Services\AdminDashboardCacheService;
use Illuminate\Support\Facades\Cache;

class TicketObserver
{
    public function creating(Ticket $ticket): void
    {
        $organizerId = Event::where('id', $ticket->event_id)->value('organizer_id');

        if ($organizerId) {
            Organizer::where('id', $organizerId)->increment('totalTicketsSold');
        }

        if ($ticket->user_id) {
            Cache::forget('dashboard-overview:' . $ticket->user_id);
        }

        AdminDashboardCacheService::invalidateOverview();
    }

    public function deleting(Ticket $ticket): void
    {
        // Offline caches must learn the ticket is gone (hard delete).
        OfflineTicketTombstone::record($ticket, 'delete');

        $organizerId = Event::where('id', $ticket->event_id)->value('organizer_id');

        if ($organizerId) {
            Organizer::where('id', $organizerId)->decrement('totalTicketsSold');
        }

        if ($ticket->user_id) {
            Cache::forget('dashboard-overview:' . $ticket->user_id);
        }

        AdminDashboardCacheService::invalidateOverview();
    }

    public function updated(Ticket $ticket): void
    {
        // Offline tombstones: void/refund removes the ticket from caches;
        // transfer invalidates the previously cached QR/attendee (the
        // replacement row is re-delivered by delta sync when still valid
        // for the same organizer — see OfflineSyncService suppression).
        if ($ticket->wasChanged('status') && $ticket->status === 'void') {
            OfflineTicketTombstone::record(
                $ticket,
                $ticket->refund_status === 'completed' ? 'refund' : 'void'
            );
        } elseif ($ticket->wasChanged('refund_status') && $ticket->refund_status === 'completed') {
            OfflineTicketTombstone::record($ticket, 'refund');
        } elseif ($ticket->wasChanged(['user_id', 'attendee_email', 'event_id'])) {
            OfflineTicketTombstone::record(
                $ticket,
                'transfer',
                $ticket->getOriginal('event_id') !== null ? (int) $ticket->getOriginal('event_id') : null
            );
        }

        if ($ticket->user_id) {
            Cache::forget('dashboard-overview:' . $ticket->user_id);
        }

        $originalUserId = $ticket->getOriginal('user_id');
        if ($originalUserId && (string) $originalUserId !== (string) $ticket->user_id) {
            Cache::forget('dashboard-overview:' . $originalUserId);
        }

        AdminDashboardCacheService::invalidateOverview();
    }
}

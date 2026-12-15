<?php

namespace App\Observers;

use App\Features\Checkout\Models\Ticket;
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

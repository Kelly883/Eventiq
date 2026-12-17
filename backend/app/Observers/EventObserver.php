<?php

namespace App\Observers;

use App\Features\Checkout\Models\Ticket;
use App\Models\AnalyticsEventsMetric;
use App\Models\Event;
use App\Models\EventsCalendarSummary;
use App\Services\AdminDashboardCacheService;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;

class EventObserver
{
    public function created(Event $event): void
    {
        AnalyticsEventsMetric::firstOrCreate(
            ['event_id' => $event->id],
            [
                'id' => (string) Str::uuid(),
                'organizer_id' => $event->organizer_id,
                'total_revenue' => 0,
                'total_tickets_sold' => 0,
                'total_page_views' => 0,
                'total_ticket_page_views' => 0,
                'conversion_rate' => 0,
                'average_ticket_price' => 0,
                'peak_sales_hour' => null,
                'top_ticket_tier_id' => null,
                'last_updated_at' => now(),
            ]
        );

        if ($event->start_datetime) {
            EventsCalendarSummary::refreshForDate($event->start_datetime->format('Y-m-d'));
        }

        AdminDashboardCacheService::invalidateOverview();
    }

    public function updated(Event $event): void
    {
        $analytics = AnalyticsEventsMetric::where('event_id', $event->id)->first();
        if ($analytics) {
            $analytics->update(['last_updated_at' => now()]);
        }

        if ($event->start_datetime) {
            EventsCalendarSummary::refreshForDate($event->start_datetime->format('Y-m-d'));
        }
        if ($event->getOriginal('start_datetime') && $event->getOriginal('start_datetime') != $event->start_datetime) {
            EventsCalendarSummary::refreshForDate(
                Carbon::parse($event->getOriginal('start_datetime'))->format('Y-m-d')
            );
        }

        if ($event->wasChanged(['start_datetime', 'end_datetime', 'title', 'venue_name'])) {
            $this->forgetDashboardForTicketOwners($event);
        }

        AdminDashboardCacheService::invalidateOverview();
    }

    public function deleted(Event $event): void
    {
        // Tombstone every ticket so offline caches drop the event's
        // tickets instead of crashing/keeping them forever.
        Ticket::where('event_id', $event->id)
            ->each(fn (Ticket $ticket) => \App\Features\OfflineSync\Models\OfflineTicketTombstone::record($ticket, 'event_deleted'));

        if ($event->start_datetime) {
            EventsCalendarSummary::refreshForDate($event->start_datetime->format('Y-m-d'));
        }

        $this->forgetDashboardForTicketOwners($event);

        AdminDashboardCacheService::invalidateOverview();
    }

    public function restored(Event $event): void
    {
        if ($event->start_datetime) {
            EventsCalendarSummary::refreshForDate($event->start_datetime->format('Y-m-d'));
        }

        $this->forgetDashboardForTicketOwners($event);

        AdminDashboardCacheService::invalidateOverview();
    }

    private function forgetDashboardForTicketOwners(Event $event): void
    {
        Ticket::where('event_id', $event->id)
            ->distinct()
            ->pluck('user_id')
            ->filter()
            ->each(fn ($userId) => Cache::forget('dashboard-overview:' . $userId));
    }
}

<?php

namespace App\Observers;

use App\Features\Checkout\Models\Ticket;
use App\Models\AnalyticsEventsMetric;
use App\Models\Event;
use App\Models\EventsCalendarSummary;
use App\Services\AdminDashboardCacheService;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

class EventObserver
{
    public function created(Event $event): void
    {
        // Best-effort bookkeeping: analytics/calendar rows must never
        // kill event creation. Production 2026-12-28: firstOrCreate
        // inside the store transaction 500ed the whole request when
        // the analytics schema diverged. insertOrIgnore is
        // conflict-safe (unique event_id, see 2026_12_28_000001) and
        // the savepoint wrapper keeps any other failure from
        // poisoning the caller's transaction (25P02 class).
        $this->bestEffort('analytics_metric', $event, function () use ($event) {
            $now = now();
            AnalyticsEventsMetric::query()->insertOrIgnore([
                'id' => (string) Str::uuid(),
                'event_id' => $event->id,
                'organizer_id' => $event->organizer_id,
                'total_revenue' => 0,
                'total_tickets_sold' => 0,
                'total_page_views' => 0,
                'total_ticket_page_views' => 0,
                'conversion_rate' => 0,
                'average_ticket_price' => 0,
                'peak_sales_hour' => null,
                'top_ticket_tier_id' => null,
                'last_updated_at' => $now,
                'created_at' => $now,
                'updated_at' => $now,
            ]);
        });

        $this->refreshCalendar($event);

        AdminDashboardCacheService::invalidateOverview();
    }

    private function refreshCalendar(Event $event, bool $includeOriginal = false): void
    {
        if ($event->start_datetime) {
            $date = $event->start_datetime->format('Y-m-d');
            $this->bestEffort('calendar_summary', $event, fn () => EventsCalendarSummary::refreshForDate($date));
        }
        if ($includeOriginal && $event->getOriginal('start_datetime')
            && $event->getOriginal('start_datetime') != $event->start_datetime) {
            $date = Carbon::parse($event->getOriginal('start_datetime'))->format('Y-m-d');
            $this->bestEffort('calendar_summary_original', $event, fn () => EventsCalendarSummary::refreshForDate($date));
        }
    }

    private function bestEffort(string $step, Event $event, callable $fn): void
    {
        try {
            // Nested transaction = savepoint on Postgres/SQLite, so a
            // failure rolls back only this step, not the caller's work.
            DB::transaction($fn);
        } catch (\Throwable $e) {
            Log::warning('event_observer.best_effort_failed', [
                'step' => $step,
                'event_id' => $event->id,
                'sqlstate' => $e instanceof \PDOException ? ($e->errorInfo[0] ?? null) : null,
                'error' => $e->getMessage(),
            ]);
        }
    }

    public function updated(Event $event): void
    {
        $analytics = AnalyticsEventsMetric::where('event_id', $event->id)->first();
        if ($analytics) {
            $analytics->update(['last_updated_at' => now()]);
        }

        $this->refreshCalendar($event, includeOriginal: true);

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

        $this->refreshCalendar($event);

        $this->forgetDashboardForTicketOwners($event);

        AdminDashboardCacheService::invalidateOverview();
    }

    public function restored(Event $event): void
    {
        $this->refreshCalendar($event);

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

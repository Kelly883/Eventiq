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
    /**
     * ALL bookkeeping runs after commit (autocommit), never inside
     * the caller's transaction. Prod 2026-12-28 publish: the
     * transaction was already aborted before the observer
     * savepoints could establish (analytics+calendar
     * savepoint_establish_failed 25P02, event_id 8 and 9 on both
     * attempts), so savepoint best-effort inside the transaction
     * is not sufficient isolation. Deferring to afterCommit means
     * a diverged analytics/calendar/cache schema can only fail
     * its own autocommit statement, logged, never the publish.
     * Outside a transaction the work runs immediately.
     */
    private function defer(callable $fn): void
    {
        if (DB::transactionLevel() > 0) {
            DB::afterCommit($fn);
        } else {
            $fn();
        }
    }

    public function created(Event $event): void
    {
        $this->defer(fn () => $this->createdNow($event));
    }

    public function createdNow(Event $event): void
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

        $this->invalidateCache($event);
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
        // Explicit savepoint, not nested DB::transaction(): Laravel's
        // nested transaction skips savepoint rollback on concurrency
        // errors and desyncs its level counter when rollback fails,
        // leaving the publish transaction aborted (prod 2026-12-28:
        // analytics + calendar both 25P02, tiers insert 25P02).
        \App\Support\SafeSavepoint::run(
            'event_observer.' . $step,
            $fn,
            ['event_id' => $event->id],
        );
    }

    public function updated(Event $event): void
    {
        $this->defer(fn () => $this->updatedNow($event));
    }

    public function updatedNow(Event $event): void
    {
        // Tier creation touches the parent event (updated_at), so
        // this also runs inside the publish transaction: the
        // analytics read/write must be savepoint best-effort like
        // created(), never a poison source.
        $this->bestEffort('analytics_touch', $event, function () use ($event) {
            $analytics = AnalyticsEventsMetric::where('event_id', $event->id)->first();
            if ($analytics) {
                $analytics->update(['last_updated_at' => now()]);
            }
        });

        $this->refreshCalendar($event, includeOriginal: true);

        if ($event->wasChanged(['start_datetime', 'end_datetime', 'title', 'venue_name'])) {
            $this->forgetDashboardForTicketOwners($event);
        }

        $this->invalidateCache($event);
    }

    public function deleted(Event $event): void
    {
        $this->defer(fn () => $this->deletedNow($event));
    }

    public function deletedNow(Event $event): void
    {
        // Tombstone every ticket so offline caches drop the event's
        // tickets instead of crashing/keeping them forever.
        Ticket::where('event_id', $event->id)
            ->each(fn (Ticket $ticket) => \App\Features\OfflineSync\Models\OfflineTicketTombstone::record($ticket, 'event_deleted'));

        $this->refreshCalendar($event);

        $this->forgetDashboardForTicketOwners($event);

        $this->invalidateCache($event);
    }

    public function restored(Event $event): void
    {
        $this->defer(fn () => $this->restoredNow($event));
    }

    public function restoredNow(Event $event): void
    {
        $this->refreshCalendar($event);

        $this->forgetDashboardForTicketOwners($event);

        $this->invalidateCache($event);
    }

    private function invalidateCache(Event $event): void
    {
        // Cache store may be database-backed; a diverged cache
        // table inside the caller's transaction must not poison it.
        try {
            AdminDashboardCacheService::invalidateOverview();
        } catch (\Throwable $e) {
            Log::warning('event_observer.cache_invalidate_failed', [
                'event_id' => $event->id,
                'error' => $e->getMessage(),
            ]);
        }
    }

    private function forgetDashboardForTicketOwners(Event $event): void
    {
        Ticket::where('event_id', $event->id)
            ->distinct()
            ->pluck('user_id')
            ->filter()
            ->each(function ($userId) {
                try {
                    Cache::forget('dashboard-overview:' . $userId);
                } catch (\Throwable) {
                }
            });
    }
}

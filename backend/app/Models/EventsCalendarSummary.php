<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\DB;

class EventsCalendarSummary extends Model
{
    protected $table = 'events_calendar_summary';

    protected $fillable = [
        'event_date',
        'total_events',
        'total_capacity',
        'published_events',
        'published_capacity',
        'draft_events',
        'cancelled_events',
        'last_refreshed_at',
    ];

    protected $casts = [
        'event_date' => 'date',
        'total_events' => 'integer',
        'total_capacity' => 'integer',
        'published_events' => 'integer',
        'published_capacity' => 'integer',
        'draft_events' => 'integer',
        'cancelled_events' => 'integer',
        'last_refreshed_at' => 'datetime',
    ];

    /**
     * Scope a query to only include dates within a range.
     */
    public function scopeInDateRange($query, string $startDate, string $endDate)
    {
        return $query->whereDate('event_date', '>=', $startDate)
                     ->whereDate('event_date', '<=', $endDate);
    }

    /**
     * Scope a query to only include dates with published events.
     */
    public function scopeHasPublishedEvents($query)
    {
        return $query->where('published_events', '>', 0);
    }

    /**
     * Refresh the summary data from the events table for a specific date.
     */
    public static function refreshForDate(string $date): void
    {
        $stats = DB::table('events')
            ->select(
                DB::raw("DATE(start_datetime) as event_date"),
                DB::raw("COUNT(*) as total_events"),
                DB::raw("COALESCE(SUM(capacity), 0) as total_capacity"),
                DB::raw("SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) as published_events"),
                DB::raw("SUM(CASE WHEN status = 'published' THEN COALESCE(capacity, 0) ELSE 0 END) as published_capacity"),
                DB::raw("SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) as draft_events"),
                DB::raw("SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled_events")
            )
            ->whereNotNull('start_datetime')
            ->where(DB::raw("DATE(start_datetime)"), '=', $date)
            // Postgres requires the bare DATE(start_datetime) select to
            // appear in GROUP BY (SQLite tolerates it); without this,
            // event create/update/delete 500s on Postgres via the observer.
            ->groupBy(DB::raw("DATE(start_datetime)"))
            ->first();

        if ($stats && $stats->total_events > 0) {
            $eventDate = \Carbon\Carbon::parse($stats->event_date)->startOfDay();
            // Conflict-safe upsert on the unique event_date index;
            // updateOrCreate's catch-and-requery can poison an
            // enclosing transaction on Postgres (25P02 class).
            $now = now();
            self::query()->upsert([[
                'event_date' => $eventDate->format('Y-m-d'),
                'total_events' => $stats->total_events,
                'total_capacity' => $stats->total_capacity,
                'published_events' => $stats->published_events,
                'published_capacity' => $stats->published_capacity,
                'draft_events' => $stats->draft_events,
                'cancelled_events' => $stats->cancelled_events,
                'last_refreshed_at' => $now,
                'created_at' => $now,
                'updated_at' => $now,
            ]], ['event_date'], [
                'total_events', 'total_capacity', 'published_events',
                'published_capacity', 'draft_events', 'cancelled_events',
                'last_refreshed_at', 'updated_at',
            ]);
        } else {
            self::where('event_date', $date)->delete();
        }
    }

    /**
     * Full refresh of the entire calendar summary table.
     */
    public static function fullRefresh(): void
    {
        self::truncate();

        DB::statement("
            INSERT INTO events_calendar_summary 
                (event_date, total_events, total_capacity, published_events, published_capacity, draft_events, cancelled_events, last_refreshed_at, created_at, updated_at)
            SELECT 
                DATE(start_datetime) as event_date,
                COUNT(*) as total_events,
                COALESCE(SUM(capacity), 0) as total_capacity,
                SUM(CASE WHEN status = 'published' THEN 1 ELSE 0 END) as published_events,
                SUM(CASE WHEN status = 'published' THEN COALESCE(capacity, 0) ELSE 0 END) as published_capacity,
                SUM(CASE WHEN status = 'draft' THEN 1 ELSE 0 END) as draft_events,
                SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) as cancelled_events,
                    CURRENT_TIMESTAMP as last_refreshed_at,
                    CURRENT_TIMESTAMP as created_at,
                    CURRENT_TIMESTAMP as updated_at
            FROM events
            WHERE start_datetime IS NOT NULL
            GROUP BY DATE(start_datetime)
        ");
    }
}

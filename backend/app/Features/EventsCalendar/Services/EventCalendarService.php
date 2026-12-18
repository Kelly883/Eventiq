<?php

namespace App\Features\EventsCalendar\Services;

use App\Features\EventsCalendar\Http\Resources\CalendarEventResource;
use App\Models\Event;
use App\Models\Organizer;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Cache;

/**
 * Public events calendar.
 *
 * Visibility: published + is_public events from public, verified
 * organizers only. Summary counts are computed from that same visible
 * set -- draft/cancelled/private aggregates never leak (the old
 * summary read total/draft/cancelled counts straight from the
 * events_calendar_summary table).
 *
 * Dates: start_date/end_date/day are user-local dates in ?timezone=;
 * they are converted to UTC bounds exactly once, in buildEventsQuery.
 * (The old day/month code converted the local date to UTC first and
 * then re-interpreted it as local, shifting Lagos users a day back.)
 *
 * Prices: min_price/max_price are exact effective prices (valid
 * pricing window > early-bird > base) computed from eager-loaded
 * tiers/windows for the returned page; expired/future/exhausted
 * windows never count, so an event only reads is_free when a visible
 * tier genuinely costs 0. currency comes from the cheapest tier, else
 * the event -- never hardcoded. The SQL aggregate used for
 * price filtering/sorting applies the same validity rules.
 */
class EventCalendarService
{
    /**
     * Month overview. ?date= picks the month (user-local); explicit
     * start_date/end_date override the month bounds.
     */
    public function getMonthOverview(array $filters): array
    {
        $tz = $this->resolveTimezone($filters['timezone'] ?? null);

        $monthDate = isset($filters['date'])
            ? Carbon::createFromFormat('Y-m-d', $filters['date'], $tz)
            : Carbon::now($tz);

        $filters['start_date'] = $filters['start_date'] ?? $monthDate->copy()->startOfMonth()->toDateString();
        $filters['end_date'] = $filters['end_date'] ?? $monthDate->copy()->endOfMonth()->toDateString();

        return $this->getRangeOverview($filters, $tz);
    }

    /**
     * Day detail. The :date route param is a user-local date; it stays
     * a local date string and buildEventsQuery converts its bounds to
     * UTC. Converting here as well shifted the day for UTC+ timezones.
     */
    public function getDayDetails(array $filters): array
    {
        $tz = $this->resolveTimezone($filters['timezone'] ?? null);

        $day = $filters['date'] ?? Carbon::now($tz)->toDateString();

        $filters['start_date'] = $day;
        $filters['end_date'] = $day;

        return $this->getRangeOverview($filters, $tz);
    }

    /**
     * Range overview. start_date/end_date are user-local dates.
     */
    public function getRangeOverview(array $filters, ?string $userTimezone = null): array
    {
        $tz = $userTimezone ?? $this->resolveTimezone($filters['timezone'] ?? null);
        $query = $this->buildEventsQuery($filters, $tz);

        $sortDirection = ($filters['sort'] ?? 'asc') === 'desc' ? 'desc' : 'asc';
        $sortBy = $filters['sort_by'] ?? 'date';
        $perPage = $this->resolvePerPage($filters);

        if ($sortBy === 'price') {
            // Priceless events last on both engines (PG/SQLite disagree
            // on default NULL ordering).
            $query->orderByRaw('CASE WHEN pw.min_price IS NULL THEN 1 ELSE 0 END');
        }

        $events = $query
            ->orderBy($this->resolveSortColumn($sortBy), $sortDirection)
            ->orderBy('events.start_datetime')
            ->orderBy('events.id')
            ->paginate($perPage)
            ->appends($filters);

        $this->applyExactPricing($events->getCollection());

        $events->setCollection(
            $events->getCollection()->map(fn ($event) => new CalendarEventResource($event))
        );

        $startDate = $filters['start_date'] ?? Carbon::now($tz)->startOfMonth()->toDateString();
        $endDate = $filters['end_date'] ?? Carbon::now($tz)->endOfMonth()->toDateString();

        $cacheKey = $this->buildSummaryCacheKey($filters, $startDate, $endDate, $tz);
        $summary = Cache::remember($cacheKey, 300, fn () => $this->buildSummary($filters, $tz, $startDate, $endDate));

        return [
            'events' => $events,
            'summary' => $summary,
            'filters' => [
                'start_date' => $startDate,
                'end_date' => $endDate,
                'status' => 'published',
                'category' => $filters['category'] ?? null,
                'location' => $filters['location'] ?? null,
                'min_price' => $filters['min_price'] ?? null,
                'max_price' => $filters['max_price'] ?? null,
                'organizer_id' => $filters['organizer_id'] ?? null,
                'per_page' => $perPage,
                'sort_by' => $sortBy,
                'sort' => $sortDirection,
                'timezone' => $tz,
            ],
        ];
    }

    /**
     * Per-day counts of publicly visible events starting in the range,
     * grouped by user-local date. Only published figures exist here --
     * there is no draft/cancelled/total-including-unpublished number
     * for an anonymous visitor to read. total_events is the public
     * total (== published_events), kept for existing consumers.
     */
    private function buildSummary(array $filters, string $tz, string $startDate, string $endDate): array
    {
        $utcStart = Carbon::createFromFormat('Y-m-d', $startDate, $tz)->startOfDay()->setTimezone('UTC');
        $utcEnd = Carbon::createFromFormat('Y-m-d', $endDate, $tz)->endOfDay()->setTimezone('UTC');

        $query = Event::query()
            ->where('events.status', 'published')
            ->where('events.is_public', true)
            ->whereBetween('events.start_datetime', [$utcStart->toDateTimeString(), $utcEnd->toDateTimeString()])
            ->whereExists($this->publicOrganizerExists());

        $this->applySummaryFilters($query, $filters);

        $rows = $query->get(['events.start_datetime', 'events.capacity']);

        $byDate = [];
        foreach ($rows as $row) {
            $localDate = Carbon::parse($row->start_datetime, 'UTC')->setTimezone($tz)->toDateString();
            $byDate[$localDate] ??= ['count' => 0, 'capacity' => 0];
            $byDate[$localDate]['count']++;
            $byDate[$localDate]['capacity'] += (int) ($row->capacity ?? 0);
        }
        ksort($byDate);

        $refreshedAt = Carbon::now()->toIso8601String();

        return collect($byDate)->map(fn ($stats, $date) => [
            'event_date' => $date,
            'total_events' => $stats['count'],
            'published_events' => $stats['count'],
            'published_capacity' => $stats['capacity'],
            'last_refreshed_at' => $refreshedAt,
        ])->values()->all();
    }

    private function applySummaryFilters($query, array $filters): void
    {
        if (! empty($filters['category'])) {
            $query->whereRaw('LOWER(events.category) = LOWER(?)', [trim((string) $filters['category'])]);
        }

        if (! empty($filters['location'])) {
            $pattern = '%' . $this->escapeLike((string) $filters['location']) . '%';
            $query->where(function ($q) use ($pattern) {
                $q->whereRaw("LOWER(events.venue_name) LIKE LOWER(?) ESCAPE '!'", [$pattern])
                    ->orWhereRaw("LOWER(events.venue_address) LIKE LOWER(?) ESCAPE '!'", [$pattern]);
            });
        }

        if (! empty($filters['organizer_id'])) {
            $organizer = Organizer::query()
                ->where('id', (int) $filters['organizer_id'])
                ->where('isPublic', true)
                ->where('verificationStatus', 'verified')
                ->first();
            // Private/unverified organizer: empty summary, no existence leak.
            $organizer
                ? $query->where('events.organizer_id', $organizer->id)
                : $query->whereRaw('1 = 0');
        }
    }

    /**
     * Exact display pricing for the returned page, from eager-loaded
     * visible tiers + their windows (one query each, no per-event N+1).
     * Events without visible tiers fall back to currently valid
     * event-level windows; otherwise min_price is null and is_free
     * false -- never a misleading "Free".
     */
    private function applyExactPricing($events): void
    {
        if ($events->isEmpty()) {
            return;
        }

        $events->load([
            'ticketTiers' => fn ($q) => $q->publiclyVisible()->orderBy('tier_order')->orderBy('id'),
            'ticketTiers.pricingWindows',
            'pricingWindows',
        ]);

        $now = Carbon::now();

        foreach ($events as $event) {
            $tiers = $event->ticketTiers;
            $minPrice = null;
            $maxPrice = null;
            $currency = $event->currency ?? null;

            if ($tiers->isNotEmpty()) {
                $priced = $tiers->map(fn ($tier) => [
                    'price' => $tier->getEffectivePrice($now),
                    'currency' => $tier->currency,
                ]);
                $cheapest = $priced->sortBy('price')->first();
                $minPrice = $cheapest['price'];
                $maxPrice = $priced->max('price');
                $currency = $cheapest['currency'] ?? $currency;
            } else {
                $validWindows = $event->pricingWindows->filter(fn ($w) => $w->ticket_category_id === null
                    && $w->is_active
                    && $w->deleted_at === null
                    && (float) $w->price > 0
                    && $w->start_date_time !== null && $w->start_date_time->lte($now)
                    && $w->end_date_time !== null && $w->end_date_time->gte($now)
                    && ($w->quantity_limit === null || $w->quantity_sold < $w->quantity_limit));
                if ($validWindows->isNotEmpty()) {
                    $minPrice = (float) $validWindows->min(fn ($w) => (float) $w->price);
                    $maxPrice = (float) $validWindows->max(fn ($w) => (float) $w->price);
                }
            }

            $event->setAttribute('min_price', $minPrice);
            $event->setAttribute('max_price', $maxPrice);
            $event->setAttribute('currency', $currency);
            $event->setAttribute('is_free', $minPrice !== null && (float) $minPrice === 0.0);
        }
    }

    /**
     * Events query with timezone-aware date filtering. Always
     * published + public + public-verified organizer.
     */
    private function buildEventsQuery(array $filters, string $userTimezone = 'UTC')
    {
        $inventoryAgg = DB::table('ticket_inventory')
            ->select([
                'event_id',
                DB::raw('SUM(total_allocated - total_sold) as total_available_sum'),
                DB::raw('SUM(total_sold) as total_sold_sum'),
                DB::raw('MAX(low_stock_threshold) as low_stock_threshold'),
            ])
            ->groupBy('event_id');

        // Price aggregate for filtering/sorting: candidate prices are
        // visible-tier base prices plus currently valid windows only
        // (active, in date range, price > 0, quantity remaining,
        // pricing a visible tier or event-level). Expired/future
        // windows and draft/deactivated tiers never count. Exact
        // effective prices for display are computed in
        // applyExactPricing().
        $now = Carbon::now();
        $tierPrices = DB::table('ticket_tiers')
            ->select(['event_id', DB::raw('CAST(price AS DECIMAL(12,2)) as price')])
            ->where('status', 'published')
            ->where('is_active', true)
            ->where(function ($q) {
                $q->whereNull('is_visible')->orWhere('is_visible', true);
            })
            ->whereNull('deleted_at');
        $windowPrices = DB::table('pricing_windows')
            ->select(['event_id', DB::raw('CAST(price AS DECIMAL(12,2)) as price')])
            ->where('is_active', true)
            ->whereNull('deleted_at')
            ->where('price', '>', 0)
            // Explicit datetime strings: a Carbon binding inside the
            // union subquery serializes as ISO-8601 (T...Z), which
            // breaks string date comparison on SQLite.
            ->where('start_date_time', '<=', $now->toDateTimeString())
            ->where('end_date_time', '>=', $now->toDateTimeString())
            ->where(function ($q) {
                $q->whereNull('quantity_limit')
                    ->orWhereRaw('quantity_sold < quantity_limit');
            })
            ->where(function ($q) {
                $q->whereNull('ticket_category_id')
                    ->orWhereExists(function ($exists) {
                        $exists->selectRaw('1')
                            ->from('ticket_tiers')
                            ->whereColumn('ticket_tiers.id', 'pricing_windows.ticket_category_id')
                            ->where('ticket_tiers.status', 'published')
                            ->where('ticket_tiers.is_active', true)
                            ->whereNull('ticket_tiers.deleted_at');
                    });
            });
        $pricingAgg = DB::query()
            ->fromSub($tierPrices->unionAll($windowPrices), 'cand')
            ->select([
                'event_id',
                DB::raw('MIN(price) as min_price'),
                DB::raw('MAX(price) as max_price'),
            ])
            ->groupBy('event_id');

        $popularityAgg = DB::table('tickets')
            ->select([
                'event_id',
                DB::raw('COUNT(*) as tickets_sold'),
            ])
            ->groupBy('event_id');

        $query = Event::query()
            ->with('organizer')
            ->leftJoinSub($inventoryAgg, 'inv', function ($join) {
                $join->on('inv.event_id', '=', 'events.id');
            })
            ->leftJoinSub($pricingAgg, 'pw', function ($join) {
                $join->on('pw.event_id', '=', 'events.id');
            })
            ->leftJoinSub($popularityAgg, 'pop', function ($join) {
                $join->on('pop.event_id', '=', 'events.id');
            })
            ->select([
                'events.id',
                'events.organizer_id',
                'events.title',
                'events.slug',
                'events.description',
                'events.start_datetime',
                'events.end_datetime',
                'events.timezone',
                'events.currency',
                'events.venue_name',
                'events.venue_address',
                'events.banner_image_url',
                'events.status',
                'events.is_public',
                'events.category',
                'events.capacity',
                DB::raw('COALESCE(inv.total_available_sum, 0) as total_available'),
                DB::raw('COALESCE(inv.total_sold_sum, 0) as total_sold'),
                DB::raw('COALESCE(inv.low_stock_threshold, 10) as low_stock_threshold'),
                DB::raw('pw.min_price as min_price'),
                DB::raw('pw.max_price as max_price'),
                DB::raw('COALESCE(pop.tickets_sold, 0) as popularity'),
            ]);

        // Always enforce published + public -- never user-overridable.
        $query->where('events.status', 'published');
        $query->where('events.is_public', true);
        $query->whereExists($this->publicOrganizerExists());

        // Timezone-aware overlap: event [start, end] overlaps the
        // user-local range converted to UTC bounds.
        if (! empty($filters['start_date'])) {
            $utcStart = Carbon::createFromFormat('Y-m-d', $filters['start_date'], $userTimezone)
                ->startOfDay()
                ->setTimezone('UTC')
                ->toDateTimeString();
            $query->where('events.end_datetime', '>=', $utcStart);
        }

        if (! empty($filters['end_date'])) {
            $utcEnd = Carbon::createFromFormat('Y-m-d', $filters['end_date'], $userTimezone)
                ->endOfDay()
                ->setTimezone('UTC')
                ->toDateTimeString();
            $query->where('events.start_datetime', '<=', $utcEnd);
        }

        if (! empty($filters['category'])) {
            $query->whereRaw('LOWER(events.category) = LOWER(?)', [trim((string) $filters['category'])]);
        }

        if (! empty($filters['location'])) {
            $pattern = '%' . $this->escapeLike((string) $filters['location']) . '%';
            $query->where(function ($q) use ($pattern) {
                $q->whereRaw("LOWER(events.venue_name) LIKE LOWER(?) ESCAPE '!'", [$pattern])
                    ->orWhereRaw("LOWER(events.venue_address) LIKE LOWER(?) ESCAPE '!'", [$pattern]);
            });
        }

        if (! empty($filters['organizer_id'])) {
            $organizerId = (int) $filters['organizer_id'];

            $organizer = Organizer::query()
                ->where('id', $organizerId)
                ->where('isPublic', true)
                ->where('verificationStatus', 'verified')
                ->first();

            if (! $organizer) {
                // Force no results -- don't leak that the organizer exists.
                $query->whereRaw('1 = 0');
            } else {
                $query->where('events.organizer_id', $organizerId);
            }
        }

        // CAST gives the aggregate numeric affinity on SQLite, where a
        // bare expression compared to a string-bound float would
        // compare as TEXT (numeric < text, always).
        if (isset($filters['min_price'])) {
            $query->whereRaw('CAST(pw.min_price AS DECIMAL(12,2)) >= ?', [(float) $filters['min_price']]);
        }

        if (isset($filters['max_price'])) {
            $query->whereRaw('CAST(pw.max_price AS DECIMAL(12,2)) <= ?', [(float) $filters['max_price']]);
        }

        return $query;
    }

    private function publicOrganizerExists(): \Closure
    {
        return function ($q) {
            $q->selectRaw('1')
                ->from('organizers')
                ->whereRaw('organizers.id = events.organizer_id')
                ->where('organizers.isPublic', true)
                ->where('organizers.verificationStatus', 'verified');
        };
    }

    private function escapeLike(string $value): string
    {
        // '!' escape char: backslash breaks PDO-pgsql placeholder
        // parsing (HY093) in ESCAPE '\\'.
        return str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $value);
    }

    private function resolveSortColumn(string $sortBy): string
    {
        return match ($sortBy) {
            'price' => 'pw.min_price',
            'popularity' => 'popularity',
            default => 'events.start_datetime',
        };
    }

    private function resolveTimezone(?string $tz): string
    {
        if ($tz && in_array($tz, \DateTimeZone::listIdentifiers(), true)) {
            return $tz;
        }
        return 'UTC';
    }

    /**
     * Cache key includes every filter that affects the summary,
     * timezone included (same local range in Lagos vs UTC groups
     * events onto different days).
     */
    private function buildSummaryCacheKey(array $filters, string $startDate, string $endDate, string $tz): string
    {
        $summaryRelevant = [
            'start_date' => $startDate,
            'end_date' => $endDate,
            'timezone' => $tz,
            'category' => isset($filters['category']) ? strtolower(trim((string) $filters['category'])) : null,
            'location' => $filters['location'] ?? null,
            'organizer_id' => $filters['organizer_id'] ?? null,
            'min_price' => $filters['min_price'] ?? null,
            'max_price' => $filters['max_price'] ?? null,
        ];

        return 'calendar_summary_v2_' . md5(serialize($summaryRelevant));
    }

    private function resolvePerPage(array $filters): int
    {
        $perPage = isset($filters['per_page']) ? (int) $filters['per_page'] : 50;

        return max(1, min($perPage, 200));
    }
}

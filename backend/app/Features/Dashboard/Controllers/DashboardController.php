<?php

namespace App\Features\Dashboard\Controllers;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use App\Features\Dashboard\Models\OrganizerDashboardPreferences;
use App\Models\Event;
use App\Models\Organizer;
use App\Features\Analytics\Services\SalesAnalyticsService;
use Illuminate\Support\Facades\DB;
use Carbon\Carbon;

class DashboardController extends Controller
{
    private function getOrganizerForUser($user)
    {
        return Organizer::where('user_id', $user->id)->first();
    }

    private function authorizeDashboardAccess(Request $request): void
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if ($user->hasRole('admin')) {
            return;
        }

        $organizer = $this->getOrganizerForUser($user);
        if (!$organizer) {
            abort(403, 'You do not have access to this dashboard.');
        }
    }

    /**
     * Build the base query for an organizer's non-deleted events.
     */
    private function getEventQueryForOrganizer(Request $request)
    {
        $user = $request->user();
        $query = Event::query()->whereNull('deleted_at');

        if (!$user->hasRole('admin')) {
            $organizer = $this->getOrganizerForUser($user);
            if ($organizer) {
                $query->where('organizer_id', $organizer->id);
            } else {
                $query->whereRaw('1 = 0');
            }
        }

        return $query;
    }

    /**
     * GET /api/organizer/dashboard/overview
     * Aggregated metrics with trends, filtered by date range and event.
     */
    public function overview(Request $request)
    {
        $this->authorizeDashboardAccess($request);
        $user = $request->user();

        $validated = $request->validate([
            'dateRange' => 'nullable|in:last_7_days,last_30_days,last_90_days,all_time',
            'startDate' => 'nullable|date',
            'endDate' => 'nullable|date|after_or_equal:startDate',
            'eventFilter' => 'nullable|string',
            'category' => 'nullable|string|max:80',
        ]);

        $dateRange = $validated['dateRange'] ?? 'last_30_days';
        $eventFilter = $validated['eventFilter'] ?? null;

        // No response cache: the old key omitted custom start/end
        // dates (collisions) and served fake metric-table totals.
        [$startDate, $endDate] = $this->resolveDateRange($dateRange, $validated);

        $eventQuery = $this->getEventQueryForOrganizer($request);
        if ($eventFilter && $eventFilter !== 'all') {
            // Non-bigint filter can match nothing; comparing it to the
            // bigint PK would 22P02 on Postgres.
            \App\Support\IdGuard::isBigintId($eventFilter)
                ? $eventQuery->where('id', $eventFilter)
                : $eventQuery->whereRaw('1 = 0');
        }
        if (!empty($validated['category'])) {
            $eventQuery->where('category', $validated['category']);
        }
        $eventIds = $eventQuery->pluck('id')->map(fn ($id) => (int) $id)->all();
        $totalEvents = count($eventIds);

        // All-time has no previous period to compare against; its
        // trends are null (like pageViews) instead of a fabricated
        // +100% against the empty pre-epoch period.
        $isAllTime = $dateRange === 'all_time'
            && empty($validated['startDate']) && empty($validated['endDate']);

        if ($totalEvents === 0) {
            return response()->json([
                'success' => true,
                'metrics' => $this->emptyMetrics(),
                'trends' => $isAllTime
                    ? ['ticketsSold' => null, 'revenue' => null, 'pageViews' => null]
                    : $this->emptyTrends(),
            ]);
        }

        $analytics = app(SalesAnalyticsService::class);
        $current = $analytics->totalsAcrossEvents($analytics->aggregate(
            $eventIds,
            $analytics->rangeBetween($startDate->copy()->setTimezone('UTC'), $endDate->copy()->addSecond()->setTimezone('UTC'))
        ));

        $periodLength = max(1, $startDate->diffInSeconds($endDate));
        $prevEnd = $startDate->copy()->subSecond();
        $prevStart = $prevEnd->copy()->subSeconds($periodLength);
        $previous = $analytics->totalsAcrossEvents($analytics->aggregate(
            $eventIds,
            $analytics->rangeBetween($prevStart->copy()->setTimezone('UTC'), $startDate->copy()->setTimezone('UTC'))
        ));

        $sum = fn (array $rows, string $field) => array_sum(array_column($rows, $field));
        $eventsPublished = Event::whereIn('id', $eventIds)->where('status', 'published')->count();

        return response()->json([
            'success' => true,
            'metrics' => [
                'totalEvents' => $totalEvents,
                'eventsPublished' => $eventsPublished,
                'totalTicketsSold' => (int) $sum($current, 'net_tickets'),
                'ticketsRefunded' => (int) $sum($current, 'tickets_refunded'),
                // Legacy scalar summed across currencies; use
                // revenueByCurrency for the separated figures.
                'totalRevenue' => round((float) $sum($current, 'net'), 2),
                'revenueByCurrency' => $current,
                // Page views are not tracked anywhere.
                'totalPageViews' => null,
                'pageViewsAvailable' => false,
            ],
            'trends' => [
                'ticketsSold' => $isAllTime ? null : $this->calculateTrend((float) $sum($current, 'net_tickets'), (float) $sum($previous, 'net_tickets')),
                'revenue' => $isAllTime ? null : $this->calculateTrend((float) $sum($current, 'net'), (float) $sum($previous, 'net')),
                'pageViews' => null,
            ],
        ]);
    }

    /**
     * GET /api/organizer/dashboard/metrics — legacy alias.
     */
    public function getMetrics(Request $request)
    {
        return $this->overview($request);
    }

    /**
     * GET /api/organizer/dashboard/events
     * Paginated event list with sorting.
     */
    public function events(Request $request)
    {
        $this->authorizeDashboardAccess($request);

        $validated = $request->validate([
            'page' => 'nullable|integer|min:1',
            'perPage' => 'nullable|integer|min:1|max:50',
            // revenue/tickets sorting is not implemented (net totals
            // come from the orders aggregate, not a column); reject
            // it instead of silently sorting by created_at.
            'sortBy' => 'nullable|in:date,title,status',
            'sortOrder' => 'nullable|in:asc,desc',
            'status' => 'nullable|in:published,draft,cancelled,flagged,completed,all',
            'category' => 'nullable|string|max:80',
            'search' => 'nullable|string|max:255',
        ]);

        $perPage = $validated['perPage'] ?? 10;
        $sortBy = $validated['sortBy'] ?? 'date';
        $sortOrder = $validated['sortOrder'] ?? 'desc';
        $status = $validated['status'] ?? 'all';

        $query = $this->getEventQueryForOrganizer($request)
            ->with(['organizer:id,displayName']);

        if ($status === 'completed') {
            // Mirrors the organizer list's "past" definition minus
            // cancelled (which has its own filter): archived, or
            // published/flagged whose end (or start, if no end) passed.
            $now = Carbon::now();
            $query->where(function ($q) use ($now) {
                $q->where('status', 'archived')
                    ->orWhere(function ($q2) use ($now) {
                        $q2->whereIn('status', ['published', 'flagged'])
                            ->where(function ($q3) use ($now) {
                                $q3->where('end_datetime', '<', $now)
                                    ->orWhere(function ($q4) use ($now) {
                                        $q4->whereNull('end_datetime')->where('start_datetime', '<', $now);
                                    });
                            });
                    });
            });
        } elseif ($status !== 'all') {
            $query->where('status', $status);
        }

        if (!empty($validated['category'])) {
            $query->where('category', $validated['category']);
        }

        $search = trim((string) ($validated['search'] ?? ''));
        if ($search !== '') {
            // Case-insensitive title substring; escape LIKE wildcards
            // so %/_ in the query match literally.
            // LikeSearch ESCAPE '!' — ESCAPE '\\' breaks PDO-pgsql
            // placeholder parsing (Postgres 500, SQLite green).
            $query->whereRaw('LOWER(title) LIKE ? ESCAPE \'!\'', [\App\Support\LikeSearch::pattern(strtolower($search))]);
        }

        $sortColumn = match ($sortBy) {
            'date' => 'start_datetime',
            'title' => 'title',
            'status' => 'status',
            default => 'created_at',
        };

        $query->orderBy($sortColumn, $sortOrder);

        $events = $query->paginate($perPage);

        $analytics = app(SalesAnalyticsService::class);
        $aggregate = $analytics->aggregate(
            $events->getCollection()->pluck('id')->map(fn ($id) => (int) $id)->all() ?: [0],
            $analytics->allTimeRange()
        );
        $totalsByEvent = [];
        foreach ($events->getCollection() as $event) {
            $totalsByEvent[$event->id] = $analytics->totalsFor($aggregate, (int) $event->id);
        }

        return response()->json([
            'success' => true,
            'events' => $events->map(fn ($event) => [
                'id' => $event->id,
                'title' => $event->title,
                'description' => $event->description,
                'status' => $event->status,
                'category' => $event->category,
                'startDatetime' => $event->start_datetime?->toIso8601String(),
                'endDatetime' => $event->end_datetime?->toIso8601String(),
                'venueName' => $event->venue_name,
                'bannerUrl' => $event->banner_image_url,
                'organizerName' => $event->organizer?->displayName,
                'capacity' => $event->capacity,
                'ticketsSold' => (int) array_sum(array_column($totalsByEvent[$event->id] ?? [], 'net_tickets')),
                'revenue' => round((float) array_sum(array_column($totalsByEvent[$event->id] ?? [], 'net')), 2),
                'revenueByCurrency' => $totalsByEvent[$event->id] ?? [],
            ]),
            'pagination' => [
                'currentPage' => $events->currentPage(),
                'lastPage' => $events->lastPage(),
                'perPage' => $events->perPage(),
                'total' => $events->total(),
            ],
        ]);
    }

    /**
     * GET /api/organizer/dashboard/events/:eventId
     * Detailed event metrics with tier breakdown.
     */
    public function eventDetail(Request $request, $eventId)
    {
        $this->authorizeDashboardAccess($request);

        $event = $this->getEventQueryForOrganizer($request)->with([
            'ticketTiers' => fn ($q) => $q->withTrashed(),
            'pricingWindows' => fn ($q) => $q->where('is_active', true)->orderBy('start_date_time'),
        ])->find(\App\Support\IdGuard::isBigintId($eventId) ? $eventId : 0);

        if (!$event) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        $analytics = app(SalesAnalyticsService::class);
        $totals = $analytics->totalsFor(
            $analytics->aggregate([(int) $event->id], $analytics->allTimeRange()),
            (int) $event->id
        );
        $netTickets = (int) array_sum(array_column($totals, 'net_tickets'));
        $gross = (float) array_sum(array_column($totals, 'gross'));

        return response()->json([
            'success' => true,
            'event' => [
                'id' => $event->id,
                'title' => $event->title,
                'description' => $event->description,
                'status' => $event->status,
                'category' => $event->category,
                'startDatetime' => $event->start_datetime?->toIso8601String(),
                'endDatetime' => $event->end_datetime?->toIso8601String(),
                'venueName' => $event->venue_name,
                'bannerUrl' => $event->banner_image_url,
                'capacity' => $event->capacity,
                'tiers' => $event->ticketTiers->map(fn ($tier) => [
                    'id' => $tier->id,
                    'name' => $tier->name,
                    'price' => (float) $tier->price,
                    'quantity' => $tier->quantity,
                    'soldCount' => (int) ($tier->sold_count ?? 0),
                    'isActive' => (bool) $tier->is_active,
                ]),
                'pricingTimeline' => $event->pricingWindows->map(fn ($window) => [
                    'id' => $window->id,
                    'label' => $window->window_name,
                    'price' => (float) $window->price,
                    'date' => $window->start_date_time?->toIso8601String(),
                    'endDate' => $window->end_date_time?->toIso8601String(),
                ])->values(),
                'metrics' => [
                    'totalRevenue' => round((float) array_sum(array_column($totals, 'net')), 2),
                    'revenueByCurrency' => $totals,
                    'totalTicketsSold' => $netTickets,
                    'ticketsRefunded' => (int) array_sum(array_column($totals, 'tickets_refunded')),
                    // Not tracked anywhere; null instead of fake zeros.
                    'pageViews' => null,
                    'pageViewsAvailable' => false,
                    'conversionRate' => null,
                    'conversionRateAvailable' => false,
                    'averageTicketPrice' => $netTickets > 0 && count($totals) === 1
                        ? round($gross / $netTickets, 2)
                        : null,
                ],
            ],
        ]);
    }

    /**
     * GET /api/organizer/dashboard/activity-feed
     * Sales activity sorted by timestamp with filtering.
     */
    public function getActivityFeed(Request $request)
    {
        $this->authorizeDashboardAccess($request);
        $user = $request->user();

        $isAdmin = $user->hasRole('admin');
        $organizer = $isAdmin ? null : $this->getOrganizerForUser($user);
        if (!$isAdmin && !$organizer) {
            abort(403, 'No organizer profile found.');
        }

        if (!$isAdmin) {
            $prefs = OrganizerDashboardPreferences::where('organizer_id', $organizer->id)->first();
            // No preferences row means the organizer has never touched the toggle —
            // the documented default is an enabled feed, so only an explicit
            // opt-out hides it.
            if ($prefs && !$prefs->show_activity_feed) {
                return response()->json(['success' => true, 'enabled' => false, 'activities' => []]);
            }
        }

        $validated = $request->validate([
            'eventId' => 'nullable|string',
            'tierId' => 'nullable|string',
            'startDate' => 'nullable|date',
            'endDate' => 'nullable|date|after_or_equal:startDate',
            'limit' => 'nullable|integer|min:1|max:100',
        ]);

        $limit = $validated['limit'] ?? 20;

        // Real sales activity from paid orders/order_items (the sales
        // timeline table is never written by checkout). One row per
        // order line, newest first, bounded by limit.
        $query = DB::table('order_items')
            ->join('orders', 'orders.id', '=', 'order_items.order_id')
            ->join('events', 'events.id', '=', 'orders.event_id')
            ->leftJoin('ticket_tiers', 'ticket_tiers.id', '=', 'order_items.ticket_tier_id')
            ->when(!$isAdmin, fn ($q) => $q->where('events.organizer_id', $organizer->id))
            ->whereNull('events.deleted_at')
            ->whereIn('orders.status', SalesAnalyticsService::PAID_STATUSES);

        if (!empty($validated['eventId'])) {
            $query->where('orders.event_id', $validated['eventId']);
        }
        if (!empty($validated['tierId'])) {
            $query->where('order_items.ticket_tier_id', $validated['tierId']);
        }
        if (!empty($validated['startDate'])) {
            $query->where('orders.created_at', '>=', Carbon::parse($validated['startDate'])->startOfDay());
        }
        if (!empty($validated['endDate'])) {
            $query->where('orders.created_at', '<', Carbon::parse($validated['endDate'])->startOfDay()->addDay());
        }

        $activities = $query->orderByDesc('orders.created_at')
            ->limit($limit)
            ->get([
                'order_items.id as id',
                'orders.created_at as sale_timestamp',
                'orders.event_id as event_id',
                'orders.currency as currency',
                'events.title as event_title',
                'order_items.ticket_tier_id as tier_id',
                'ticket_tiers.name as tier_name',
                'order_items.quantity as quantity',
                'order_items.unit_price as unit_price',
            ])
            ->map(function ($sale) {
                $total = round((float) $sale->quantity * (float) $sale->unit_price, 2);
                $currency = strtoupper($sale->currency ?: config('payment.currency', 'NGN'));

                return [
                    'id' => $sale->id,
                    'type' => 'ticket_sale',
                    'message' => "Ticket sale: {$sale->quantity} ticket(s) for {$currency} " . number_format($total, 2),
                    'timestamp' => Carbon::parse($sale->sale_timestamp)->toIso8601String(),
                    'eventId' => (string) $sale->event_id,
                    'eventName' => $sale->event_title,
                    'eventInitials' => $this->initialsFor($sale->event_title),
                    'tierId' => $sale->tier_id,
                    'tier' => $sale->tier_name,
                    'quantity' => (int) $sale->quantity,
                    'price' => (float) $sale->unit_price,
                    'totalAmount' => $total,
                    'currency' => $currency,
                ];
            });

        return response()->json(['success' => true, 'enabled' => true, 'activities' => $activities]);
    }

    /**
     * GET /api/organizer/dashboard/preferences
     */
    public function getPreferences(Request $request)
    {
        $this->authorizeDashboardAccess($request);
        $user = $request->user();

        if ($user->hasRole('admin')) {
            return response()->json(['success' => true, 'preferences' => $this->getDefaultPreferences()]);
        }

        $organizer = $this->getOrganizerForUser($user);
        if (!$organizer) {
            abort(403, 'No organizer profile found.');
        }

        $prefs = OrganizerDashboardPreferences::where('organizer_id', $organizer->id)->first();

        return response()->json([
            'success' => true,
            'preferences' => $prefs ? $this->formatPreferences($prefs) : $this->getDefaultPreferences(),
        ]);
    }

    /**
     * PUT/PATCH /api/organizer/dashboard/preferences
     */
    public function updatePreferences(Request $request)
    {
        $this->authorizeDashboardAccess($request);
        $user = $request->user();

        $validated = $request->validate([
            'default_event_filter' => 'nullable|in:all,upcoming,past,published,draft',
            'default_date_range' => 'nullable|in:last_7_days,last_30_days,last_90_days,all_time',
            'show_activity_feed' => 'nullable|boolean',
            'auto_refresh_enabled' => 'nullable|boolean',
        ]);

        if ($user->hasRole('admin')) {
            return response()->json(['success' => true, 'preferences' => $this->getDefaultPreferences()]);
        }

        $organizer = $this->getOrganizerForUser($user);
        if (!$organizer) {
            abort(403, 'No organizer profile found.');
        }

        $prefs = OrganizerDashboardPreferences::updateOrCreate(
            ['organizer_id' => $organizer->id],
            $validated
        );

        return response()->json(['success' => true, 'preferences' => $this->formatPreferences($prefs)]);
    }

    // ────────────────────────────────────────────────────────────────────────
    // Helpers
    // ────────────────────────────────────────────────────────────────────────

    private function resolveDateRange(string $range, array $validated): array
    {
        if (!empty($validated['startDate']) && !empty($validated['endDate'])) {
            return [
                Carbon::parse($validated['startDate'])->startOfDay(),
                Carbon::parse($validated['endDate'])->endOfDay(),
            ];
        }

        $end = Carbon::now();
        $start = match ($range) {
            'last_7_days'  => (clone $end)->subDays(7),
            'last_30_days' => (clone $end)->subDays(30),
            'last_90_days' => (clone $end)->subDays(90),
            default        => Carbon::createFromTimestamp(0),
        };

        return [$start, $end];
    }

    private function calculateTrend(float $current, float $previous): array
    {
        $delta = $current - $previous;
        $pct = $previous != 0.0 ? round(($delta / abs($previous)) * 100, 2) : ($current > 0 ? 100.0 : 0.0);
        return [
            'direction' => $pct > 0.01 ? 'up' : ($pct < -0.01 ? 'down' : 'flat'),
            'percentageChange' => $pct,
            'delta' => round($delta, 2),
        ];
    }

    /**
     * Two-letter avatar initials for a title, e.g. "Lagos Jazz Festival" -> "LJ".
     */
    private function initialsFor(?string $title): string
    {
        $words = preg_split('/\s+/', trim((string) $title), -1, PREG_SPLIT_NO_EMPTY) ?: [];
        if (count($words) === 0) {
            return 'EV';
        }
        if (count($words) === 1) {
            return strtoupper(substr($words[0], 0, 2));
        }
        return strtoupper(substr($words[0], 0, 1) . substr($words[1], 0, 1));
    }

    private function emptyMetrics(): array
    {
        return ['totalEvents' => 0, 'eventsPublished' => 0, 'totalTicketsSold' => 0, 'ticketsRefunded' => 0, 'totalRevenue' => 0.0, 'revenueByCurrency' => [], 'totalPageViews' => null, 'pageViewsAvailable' => false];
    }

    private function emptyTrends(): array
    {
        return [
            'ticketsSold' => ['direction' => 'flat', 'percentageChange' => 0, 'delta' => 0],
            'revenue'     => ['direction' => 'flat', 'percentageChange' => 0, 'delta' => 0],
            'pageViews'   => null,
        ];
    }

    private function getDefaultPreferences(): array
    {
        return [
            'defaultEventFilter' => 'all',
            'defaultDateRange'   => 'last_30_days',
            'showActivityFeed'   => true,
            'autoRefreshEnabled' => false,
        ];
    }

    private function formatPreferences(OrganizerDashboardPreferences $prefs): array
    {
        return [
            'defaultEventFilter' => $prefs->default_event_filter,
            'defaultDateRange'   => $prefs->default_date_range,
            'showActivityFeed'   => (bool) $prefs->show_activity_feed,
            'autoRefreshEnabled' => (bool) $prefs->auto_refresh_enabled,
        ];
    }
}

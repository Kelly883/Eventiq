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
            abort(403, 'User does not have Organizer role'); // PRD 283 wording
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
            // PRD step 144 vocabulary (7days|30days|90days|all) is
            // accepted alongside the canonical last_*_days/all_time.
            'dateRange' => 'nullable|in:last_7_days,last_30_days,last_90_days,all_time,7days,30days,90days,all',
            'startDate' => 'nullable|date',
            'endDate' => 'nullable|date|after_or_equal:startDate',
            'eventFilter' => 'nullable|string|max:32',
            'category' => 'nullable|string|max:80',
        ]);

        $dateRange = [
            '7days' => 'last_7_days', '30days' => 'last_30_days',
            '90days' => 'last_90_days', 'all' => 'all_time',
        ][$validated['dateRange'] ?? ''] ?? ($validated['dateRange'] ?? 'last_30_days');
        $eventFilter = $validated['eventFilter'] ?? null;

        // No response cache: the old key omitted custom start/end
        // dates (collisions) and served fake metric-table totals.
        [$startDate, $endDate] = $this->resolveDateRange($dateRange, $validated);

        $eventQuery = $this->getEventQueryForOrganizer($request);
        if ($eventFilter && $eventFilter !== 'all') {
            // PRD step 144: eventFilter is all|upcoming|past|draft.
            // A bigint value keeps the established single-event filter
            // the frontend/tests already use; anything else is a 422
            // instead of silently aggregating over zero events.
            if (in_array($eventFilter, ['upcoming', 'past', 'draft'], true)) {
                $this->applyEventBucket($eventQuery, $eventFilter);
            } elseif (\App\Support\IdGuard::isBigintId($eventFilter)) {
                $eventQuery->where('id', $eventFilter);
            } else {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'eventFilter' => 'The event filter must be all, upcoming, past, draft, or an event id.',
                ]);
            }
        }
        if (!empty($validated['category'])) {
            $eventQuery->where('category', $validated['category']);
        }
        // No plucked id list: counts/aggregates run against the
        // event query itself (subquery scope), so an organizer/admin
        // with many events does not load every id into PHP and an
        // unbounded IN list on one dashboard request.
        $totalEvents = (clone $eventQuery)->count();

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
                    ? ['ticketsSold' => null, 'revenue' => null, 'pageViews' => null,
                        'revenueTrend' => null, 'ticketsTrend' => null, 'conversionTrend' => null]
                    : $this->emptyTrends(),
            ]);
        }

        $analytics = app(SalesAnalyticsService::class);
        // Subquery scope + cross-event grouping: one totals row per
        // currency comes back, however many events match.
        $eventScope = fn () => (clone $eventQuery)->select('events.id');
        $current = $analytics->totalsAcrossEvents($analytics->aggregate(
            $eventScope(),
            $analytics->rangeBetween($startDate->copy()->setTimezone('UTC'), $endDate->copy()->addSecond()->setTimezone('UTC')),
            null, null, true
        ));

        $periodLength = max(1, $startDate->diffInSeconds($endDate));
        $prevEnd = $startDate->copy()->subSecond();
        $prevStart = $prevEnd->copy()->subSeconds($periodLength);
        $previous = $analytics->totalsAcrossEvents($analytics->aggregate(
            $eventScope(),
            $analytics->rangeBetween($prevStart->copy()->setTimezone('UTC'), $startDate->copy()->setTimezone('UTC')),
            null, null, true
        ));

        $sum = fn (array $rows, string $field) => array_sum(array_column($rows, $field));
        $statusCounts = (clone $eventQuery)
            ->selectRaw('status, COUNT(*) as aggregate_count')
            ->groupBy('status')->pluck('aggregate_count', 'status');
        $eventsPublished = (int) ($statusCounts['published'] ?? 0);
        $pendingReviewEvents = (int) ($statusCounts['pending_review'] ?? 0);
        $draftEvents = (int) ($statusCounts['draft'] ?? 0);
        $upcomingQuery = clone $eventQuery;
        $this->applyEventBucket($upcomingQuery, 'upcoming');
        $upcomingEventCount = $upcomingQuery->count();
        $ticketsTrend = $isAllTime ? null : $this->calculateTrend((float) $sum($current, 'net_tickets'), (float) $sum($previous, 'net_tickets'));
        $revenueTrend = $isAllTime ? null : $this->calculateTrend((float) $sum($current, 'net'), (float) $sum($previous, 'net'));

        return response()->json([
            'success' => true,
            'metrics' => [
                'totalEvents' => $totalEvents,
                // PRD step 144 field names alongside the canonical ones.
                'totalEventCount' => $totalEvents,
                'upcomingEventCount' => $upcomingEventCount,
                // Conversion needs page-view tracking, which does not
                // exist; null + flag instead of a fabricated rate.
                'averageConversionRate' => null,
                'conversionRateAvailable' => false,
                'eventsPublished' => $eventsPublished,
                // Active = published/flagged and not ended (same
                // bucket as upcomingEventCount); pending-review and
                // draft events are never counted active.
                'activeEvents' => $upcomingEventCount,
                'pendingReviewEvents' => $pendingReviewEvents,
                'draftEvents' => $draftEvents,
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
                'ticketsSold' => $ticketsTrend,
                'revenue' => $revenueTrend,
                'pageViews' => null,
                // PRD step 144 direction strings ('up'|'down'|'flat');
                // null for all-time, where no previous period exists.
                'revenueTrend' => $revenueTrend['direction'] ?? null,
                'ticketsTrend' => $ticketsTrend['direction'] ?? null,
                'conversionTrend' => null,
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
            // PRD step 144 pagination aliases (limit/offset); when
            // present they win over page/perPage.
            'limit' => 'nullable|integer|min:1|max:50',
            'offset' => 'nullable|integer|min:0',
            'sortBy' => 'nullable|in:date,title,status,revenue,tickets',
            'sortOrder' => 'nullable|in:asc,desc',
            // PRD buckets upcoming|past alongside canonical statuses.
            'status' => 'nullable|in:published,pending_review,draft,cancelled,flagged,archived,completed,all,upcoming,past',
            'category' => 'nullable|string|max:80',
            'search' => 'nullable|string|max:255',
            // PRD 283: dashboard query vocabulary is validated wherever
            // it can appear, not silently ignored.
            'dateRange' => 'nullable|in:last_7_days,last_30_days,last_90_days,all_time,7days,30days,90days,all',
            'eventFilter' => 'nullable|in:all,upcoming,past,draft',
        ]);

        $perPage = $validated['limit'] ?? $validated['perPage'] ?? 20;
        $offset = $validated['offset'] ?? null;
        $page = $offset !== null ? intdiv($offset, $perPage) + 1 : ($validated['page'] ?? 1);
        $sortBy = $validated['sortBy'] ?? 'date';
        $sortOrder = $validated['sortOrder'] ?? ($sortBy === 'date' ? 'desc' : 'desc');
        $status = $validated['status'] ?? 'all';

        $query = $this->getEventQueryForOrganizer($request)
            ->with(['organizer:id,displayName']);

        if (!empty($validated['eventFilter']) && $validated['eventFilter'] !== 'all' && $status === 'all') {
            $this->applyEventBucket($query, $validated['eventFilter']);
        }
        if ($status === 'completed' || $status === 'past') {
            $this->applyEventBucket($query, 'past');
        } elseif ($status === 'upcoming') {
            $this->applyEventBucket($query, 'upcoming');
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

        $analytics = app(SalesAnalyticsService::class);

        if ($sortBy === 'revenue' || $sortBy === 'tickets') {
            // Rank in SQL and paginate before materializing: loading
            // every matching event row to sort in PHP made one
            // dashboard request scale with the organizer's whole
            // catalogue. The rank mirrors SalesAnalyticsService net
            // totals (gross - completed refund_requests - residual
            // gateway refunds; tickets likewise).
            $total = (clone $query)->count();
            $slice = $this->rankEventsByNet($query, $sortBy, $sortOrder)
                ->offset($offset ?? (($page - 1) * $perPage))
                ->limit($perPage)->get();
            $events = new \Illuminate\Pagination\LengthAwarePaginator(
                $slice, $total, $perPage, $page,
                ['path' => $request->url(), 'query' => $request->query()]
            );
            $aggregate = $analytics->aggregate(
                $events->getCollection()->pluck('id')->map(fn ($id) => (int) $id)->all() ?: [0],
                $analytics->allTimeRange()
            );
            $totalsByEvent = [];
            foreach ($events->getCollection() as $event) {
                $totalsByEvent[$event->id] = $analytics->totalsFor($aggregate, (int) $event->id);
            }
        } else {
            $sortColumn = match ($sortBy) {
                'date' => 'start_datetime',
                'title' => 'title',
                'status' => 'status',
                default => 'created_at',
            };
            $query->orderBy($sortColumn, $sortOrder)->orderBy('id', $sortOrder);

            if ($offset !== null) {
                $total = (clone $query)->count();
                $slice = $query->offset($offset)->limit($perPage)->get();
                $events = new \Illuminate\Pagination\LengthAwarePaginator(
                    $slice, $total, $perPage, $page,
                    ['path' => $request->url(), 'query' => $request->query()]
                );
            } else {
                $events = $query->paginate($perPage, ['*'], 'page', $page);
            }

            $aggregate = $analytics->aggregate(
                $events->getCollection()->pluck('id')->map(fn ($id) => (int) $id)->all() ?: [0],
                $analytics->allTimeRange()
            );
            $totalsByEvent = [];
            foreach ($events->getCollection() as $event) {
                $totalsByEvent[$event->id] = $analytics->totalsFor($aggregate, (int) $event->id);
            }
        }

        // Tier capacity for ticketsAvailable/utilization: one grouped
        // query over the page. A null-quantity (unlimited) tier makes
        // availability null unless the event itself caps capacity.
        $tierStats = DB::table('ticket_tiers')
            ->whereIn('event_id', $events->getCollection()->pluck('id')->all() ?: [0])
            ->whereNull('deleted_at')
            ->groupBy('event_id')
            ->selectRaw('event_id, SUM(quantity) as quantity_sum, SUM(sold_count) as sold_sum, SUM(CASE WHEN quantity IS NULL THEN 1 ELSE 0 END) as unlimited_tiers')
            ->get()->keyBy('event_id');

        return response()->json([
            'success' => true,
            'events' => $events->getCollection()->map(function ($event) use ($totalsByEvent, $tierStats) {
                $netTickets = (int) array_sum(array_column($totalsByEvent[$event->id] ?? [], 'net_tickets'));
                $revenue = round((float) array_sum(array_column($totalsByEvent[$event->id] ?? [], 'net')), 2);
                $stats = $tierStats[$event->id] ?? null;
                $capacity = $event->capacity ?? (($stats && (int) $stats->unlimited_tiers === 0 && $stats->quantity_sum !== null)
                    ? (int) $stats->quantity_sum : null);
                $ticketsAvailable = $capacity !== null ? max(0, $capacity - $netTickets) : null;

                return [
                    'id' => $event->id,
                    'title' => $event->title,
                    'description' => $event->description,
                    'status' => $event->status,
                    'category' => $event->category,
                    'date' => $event->start_datetime?->toIso8601String(),
                    'startDatetime' => $event->start_datetime?->toIso8601String(),
                    'endDatetime' => $event->end_datetime?->toIso8601String(),
                    'venueName' => $event->venue_name,
                    'thumbnailUrl' => $event->banner_image_url,
                    'bannerUrl' => $event->banner_image_url,
                    'organizerName' => $event->organizer?->displayName,
                    'capacity' => $event->capacity,
                    'ticketsSold' => $netTickets,
                    'totalTicketsSold' => $netTickets,
                    'revenue' => $revenue,
                    'totalRevenue' => $revenue,
                    'revenueByCurrency' => $totalsByEvent[$event->id] ?? [],
                    'ticketsAvailable' => $ticketsAvailable,
                    'utilizationPercentage' => $capacity !== null && $capacity > 0
                        ? round(min(100, ($netTickets / $capacity) * 100), 2) : null,
                    // Not tracked (no page views); null, not fabricated.
                    'conversionRate' => null,
                    'conversionRateAvailable' => false,
                ];
            })->values(),
            // PRD step 144 total count alongside canonical pagination.
            'total' => $events->total(),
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

        $now = Carbon::now();
        $tiers = $event->ticketTiers->map(fn ($tier) => [
            'id' => $tier->id,
            'name' => $tier->name,
            'price' => (float) $tier->price,
            'quantity' => $tier->quantity,
            'soldCount' => (int) ($tier->sold_count ?? 0),
            'ticketsAvailable' => $tier->quantity !== null
                ? max(0, (int) $tier->quantity - (int) ($tier->sold_count ?? 0)) : null,
            'salesProgressPercentage' => $tier->quantity !== null && (int) $tier->quantity > 0
                ? round(min(100, ((int) ($tier->sold_count ?? 0) / (int) $tier->quantity) * 100), 2) : null,
            'isActive' => (bool) $tier->is_active,
        ])->values();
        $pricingWindows = $event->pricingWindows->map(function ($window) use ($now) {
            $isActive = (bool) $window->is_active
                && $window->start_date_time !== null && $window->end_date_time !== null
                && $window->start_date_time->lte($now) && $window->end_date_time->gte($now);

            return [
                'id' => $window->id,
                'label' => $window->window_name,
                'windowName' => $window->window_name,
                'price' => (float) $window->price,
                'date' => $window->start_date_time?->toIso8601String(),
                'startDateTime' => $window->start_date_time?->toIso8601String(),
                'endDate' => $window->end_date_time?->toIso8601String(),
                'endDateTime' => $window->end_date_time?->toIso8601String(),
                'isActive' => $isActive,
                // Seconds until this window ends (active) or starts
                // (future); null once it has passed.
                'countdownSeconds' => $isActive
                    ? max(0, $now->diffInSeconds($window->end_date_time, false))
                    : ($window->start_date_time !== null && $window->start_date_time->gt($now)
                        ? $now->diffInSeconds($window->start_date_time, false) : null),
            ];
        })->values();

        return response()->json([
            'success' => true,
            // PRD step 144 top-level tiers/pricingWindows arrays.
            'tiers' => $tiers,
            'pricingWindows' => $pricingWindows,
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
                'tiers' => $tiers,
                'pricingWindows' => $pricingWindows,
                'pricingTimeline' => $pricingWindows,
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
            'eventId' => 'nullable|string|max:32',
            'tierId' => 'nullable|string|max:32',
            // PRD step 144 filter names.
            'eventFilter' => 'nullable|string|max:32',
            'tierFilter' => 'nullable|string|max:32',
            'startDate' => 'nullable|date',
            'endDate' => 'nullable|date|after_or_equal:startDate',
            'limit' => 'nullable|integer|min:1|max:100',
            'offset' => 'nullable|integer|min:0',
        ]);

        $limit = $validated['limit'] ?? 20;
        $offset = $validated['offset'] ?? 0;
        $eventFilter = $validated['eventId'] ?? $validated['eventFilter'] ?? null;
        $tierFilter = $validated['tierId'] ?? $validated['tierFilter'] ?? null;

        // Real sales activity from paid orders/order_items (the sales
        // timeline table is never written by checkout). One row per
        // order line, newest first, bounded by limit.
        $query = DB::table('order_items')
            ->join('orders', 'orders.id', '=', 'order_items.order_id')
            ->join('events', 'events.id', '=', 'orders.event_id')
            ->leftJoin('ticket_tiers', 'ticket_tiers.id', '=', 'order_items.ticket_tier_id')
            ->leftJoin('users', 'users.id', '=', 'orders.user_id')
            ->when(!$isAdmin, fn ($q) => $q->where('events.organizer_id', $organizer->id))
            ->whereNull('events.deleted_at')
            ->whereIn('orders.status', SalesAnalyticsService::PAID_STATUSES);

        // Non-bigint ids can match nothing; comparing them to the
        // bigint FK columns would 22P02 on Postgres (SQLite is lax).
        if (!empty($eventFilter)) {
            \App\Support\IdGuard::isBigintId($eventFilter)
                ? $query->where('orders.event_id', $eventFilter)
                : $query->whereRaw('1 = 0');
        }
        if (!empty($tierFilter)) {
            \App\Support\IdGuard::isBigintId($tierFilter)
                ? $query->where('order_items.ticket_tier_id', $tierFilter)
                : $query->whereRaw('1 = 0');
        }
        if (!empty($validated['startDate'])) {
            $query->where('orders.created_at', '>=', Carbon::parse($validated['startDate'])->startOfDay());
        }
        if (!empty($validated['endDate'])) {
            $query->where('orders.created_at', '<', Carbon::parse($validated['endDate'])->startOfDay()->addDay());
        }

        $activities = $query->orderByDesc('orders.created_at')
            ->orderByDesc('order_items.id')
            ->offset($offset)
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
                'orders.billing_email as billing_email',
                'users.email as buyer_account_email',
            ])
            ->map(function ($sale) {
                $total = round((float) $sale->quantity * (float) $sale->unit_price, 2);
                $currency = strtoupper($sale->currency ?: config('payment.currency', 'NGN'));

                return [
                    'id' => $sale->id,
                    'type' => 'ticket_sale',
                    'message' => "Ticket sale: {$sale->quantity} ticket(s) for {$currency} " . number_format($total, 2),
                    'timestamp' => Carbon::parse($sale->sale_timestamp)->toIso8601String(),
                    'saleTimestamp' => Carbon::parse($sale->sale_timestamp)->toIso8601String(),
                    'eventId' => (string) $sale->event_id,
                    'eventName' => $sale->event_title,
                    'eventInitials' => $this->initialsFor($sale->event_title),
                    'tierId' => $sale->tier_id,
                    'tier' => $sale->tier_name,
                    'tierName' => $sale->tier_name,
                    'quantity' => (int) $sale->quantity,
                    'price' => (float) $sale->unit_price,
                    'unitPrice' => (float) $sale->unit_price,
                    // The organizer's own buyers only (query is
                    // ownership-scoped; admins see all by design).
                    'buyerEmail' => $sale->billing_email ?: $sale->buyer_account_email,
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

        // PRD step 144 sends camelCase fields with 7days|30days|
        // 90days|all ranges; the frontend sends snake_case canonical
        // values. Normalize aliases into the canonical keys (an
        // explicitly sent snake_case key wins over its alias).
        $aliases = [
            'defaultEventFilter' => 'default_event_filter',
            'defaultDateRange' => 'default_date_range',
            'expandedEventId' => 'expanded_event_id',
            'showActivityFeed' => 'show_activity_feed',
            'autoRefreshEnabled' => 'auto_refresh_enabled',
        ];
        foreach ($aliases as $camel => $snake) {
            if ($request->exists($camel) && !$request->exists($snake)) {
                $request->merge([$snake => $request->input($camel)]);
            }
        }
        if (is_string($request->input('default_date_range'))) {
            $request->merge(['default_date_range' => [
                '7days' => 'last_7_days', '30days' => 'last_30_days',
                '90days' => 'last_90_days', 'all' => 'all_time',
            ][$request->input('default_date_range')] ?? $request->input('default_date_range')]);
        }

        // PRD 283: reject unknown fields instead of silently dropping
        // them (a typo'd or probing key must not look like success).
        $allowed = array_merge(array_keys($aliases), array_values($aliases));
        $unknown = array_diff(array_keys($request->all()), $allowed);
        if ($unknown !== []) {
            throw \Illuminate\Validation\ValidationException::withMessages(
                collect($unknown)->mapWithKeys(fn ($k) => [$k => 'Unknown preference field.'])->all());
        }

        $validated = $request->validate([
            'default_event_filter' => 'nullable|in:all,upcoming,past,published,draft',
            'default_date_range' => 'nullable|in:last_7_days,last_30_days,last_90_days,all_time',
            'expanded_event_id' => 'nullable|integer|min:1',
            'show_activity_feed' => 'nullable|boolean',
            'auto_refresh_enabled' => 'nullable|boolean',
        ]);

        // Explicit nulls mean "leave unchanged" for the non-nullable
        // columns (writing null would 500); expanded_event_id is the
        // one nullable column, where null clears the expansion.
        $validated = array_filter(
            $validated,
            fn ($value, $key) => $value !== null || $key === 'expanded_event_id',
            ARRAY_FILTER_USE_BOTH
        );

        if ($user->hasRole('admin')) {
            return response()->json(['success' => true, 'preferences' => $this->getDefaultPreferences()]);
        }

        $organizer = $this->getOrganizerForUser($user);
        if (!$organizer) {
            abort(403, 'No organizer profile found.');
        }

        if (!empty($validated['expanded_event_id'])) {
            // The expanded event must be the organizer's own; pointing
            // at someone else's event would leak its existence/shape
            // into this organizer's dashboard state.
            $ownsEvent = Event::where('id', $validated['expanded_event_id'])
                ->where('organizer_id', $organizer->id)
                ->whereNull('deleted_at')
                ->exists();
            if (!$ownsEvent) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'expanded_event_id' => 'The selected event is not one of your events.',
                ]);
            }
        }

        $prefs = OrganizerDashboardPreferences::firstOrNew(
            ['organizer_id' => $organizer->id]
        );
        if (!$prefs->exists) {
            // Supply the documented defaults explicitly: the table's
            // DB defaults disagree ('30days', auto-refresh on), so a
            // partial first update would otherwise persist values the
            // API itself rejects / never promised.
            $prefs->fill([
                'default_event_filter' => 'all',
                'default_date_range' => 'last_30_days',
                'expanded_event_id' => null,
                'show_activity_feed' => true,
                'auto_refresh_enabled' => false,
            ]);
        }
        $prefs->fill($validated)->save();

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
        return ['totalEvents' => 0, 'totalEventCount' => 0, 'upcomingEventCount' => 0, 'activeEvents' => 0, 'pendingReviewEvents' => 0, 'draftEvents' => 0, 'averageConversionRate' => null, 'conversionRateAvailable' => false, 'eventsPublished' => 0, 'totalTicketsSold' => 0, 'ticketsRefunded' => 0, 'totalRevenue' => 0.0, 'revenueByCurrency' => [], 'totalPageViews' => null, 'pageViewsAvailable' => false];
    }

    private function emptyTrends(): array
    {
        return [
            'ticketsSold' => ['direction' => 'flat', 'percentageChange' => 0, 'delta' => 0],
            'revenue'     => ['direction' => 'flat', 'percentageChange' => 0, 'delta' => 0],
            'pageViews'   => null,
            'revenueTrend' => 'flat',
            'ticketsTrend' => 'flat',
            'conversionTrend' => null,
        ];
    }

    /**
     * PRD step 144 event buckets. upcoming: published/flagged and not
     * yet ended (null end falls back to start); past: archived, or
     * published/flagged already ended (mirrors the events list's
     * 'completed'); draft: status draft.
     */
    /**
     * Order an events query by all-time net revenue or net tickets
     * in SQL (grouped subqueries, LEFT JOINed 1:1 per event).
     * Semantics mirror SalesAnalyticsService::aggregate totals:
     * gross = paid orders; refunds = completed refund_requests plus
     * residual gateway refunds/chargebacks not covered by a
     * refund_request; refunded tickets likewise.
     */
    private function rankEventsByNet($query, string $sortBy, string $sortOrder)
    {
        $paid = SalesAnalyticsService::PAID_STATUSES;
        $covered = '(SELECT COALESCE(SUM(COALESCE(rr.approved_amount, rr.refund_amount, 0)), 0)
            FROM refund_requests rr
            WHERE rr.status = \'completed\' AND rr.deleted_at IS NULL
              AND (rr.payment_id = payments.id
                   OR (rr.payment_id IS NULL AND rr.order_id = payments.order_id)))';
        $recorded = "(CASE WHEN payments.status = 'charged_back' THEN payments.amount
                           ELSE COALESCE(payments.refunded_amount, 0) END)";
        $residual = "(CASE WHEN {$recorded} - {$covered} > 0.004
                           THEN {$recorded} - {$covered} ELSE 0 END)";

        $gross = DB::table('orders')
            ->whereIn('orders.status', $paid)
            ->groupBy('orders.event_id')
            ->selectRaw('orders.event_id as event_id, COALESCE(SUM(orders.total_amount), 0) as gross');
        $items = DB::table('order_items')
            ->join('orders', 'orders.id', '=', 'order_items.order_id')
            ->whereIn('orders.status', $paid)
            ->groupBy('orders.event_id')
            ->selectRaw('orders.event_id as event_id, COALESCE(SUM(order_items.quantity), 0) as tickets_sold');
        $refunds = DB::table('refund_requests')
            ->leftJoin('orders', 'orders.id', '=', 'refund_requests.order_id')
            ->where('refund_requests.status', 'completed')
            ->whereNull('refund_requests.deleted_at')
            ->groupByRaw('COALESCE(refund_requests.event_id, orders.event_id)')
            ->selectRaw('COALESCE(refund_requests.event_id, orders.event_id) as event_id')
            ->selectRaw('COALESCE(SUM(COALESCE(refund_requests.approved_amount, refund_requests.refund_amount, 0)), 0) as refunds')
            ->selectRaw('COUNT(DISTINCT refund_requests.ticket_id) as tickets_refunded');
        $residualRefunds = DB::table('payments')
            ->join('orders', 'orders.id', '=', 'payments.order_id')
            ->where(function ($q) {
                $q->where(function ($q) {
                    $q->whereIn('payments.status', ['refunded', 'partially_refunded'])
                        ->where('payments.refunded_amount', '>', 0);
                })->orWhere('payments.status', 'charged_back');
            })
            ->groupBy('orders.event_id')
            ->selectRaw('orders.event_id as event_id')
            ->selectRaw("COALESCE(SUM({$residual}), 0) as refunds");
        $residualTickets = DB::table('tickets')
            ->whereIn('tickets.refund_status', ['refunded', 'fully_refunded', 'charged_back'])
            ->whereIn('tickets.order_id', function ($sub) use ($residual) {
                $sub->select('payments.order_id')->from('payments')
                    ->where(function ($q) {
                        $q->where('payments.status', 'charged_back')
                            ->orWhere(function ($q) {
                                $q->whereIn('payments.status', ['refunded', 'partially_refunded'])
                                    ->where('payments.refunded_amount', '>', 0)
                                    ->where('payments.is_fully_refunded', true);
                            });
                    })
                    ->whereRaw("{$residual} > 0");
            })
            ->whereNotExists(function ($q) {
                $q->select(DB::raw(1))->from('refund_requests')
                    ->whereColumn('refund_requests.ticket_id', 'tickets.id')
                    ->where('refund_requests.status', 'completed')
                    ->whereNull('refund_requests.deleted_at');
            })
            ->groupBy('tickets.event_id')
            ->selectRaw('tickets.event_id as event_id, COUNT(*) as tickets_refunded');

        $rank = $sortBy === 'revenue'
            ? '(COALESCE(gross_agg.gross, 0) - COALESCE(refund_agg.refunds, 0) - COALESCE(residual_agg.refunds, 0))'
            : '(COALESCE(items_agg.tickets_sold, 0) - COALESCE(refund_agg.tickets_refunded, 0) - COALESCE(residual_tickets_agg.tickets_refunded, 0))';
        $direction = $sortOrder === 'asc' ? 'asc' : 'desc';

        return $query->select('events.*')
            ->leftJoinSub($gross, 'gross_agg', 'gross_agg.event_id', '=', 'events.id')
            ->leftJoinSub($items, 'items_agg', 'items_agg.event_id', '=', 'events.id')
            ->leftJoinSub($refunds, 'refund_agg', 'refund_agg.event_id', '=', 'events.id')
            ->leftJoinSub($residualRefunds, 'residual_agg', 'residual_agg.event_id', '=', 'events.id')
            ->leftJoinSub($residualTickets, 'residual_tickets_agg', 'residual_tickets_agg.event_id', '=', 'events.id')
            ->orderByRaw("{$rank} {$direction}")
            // Tie-break matches the previous stable PHP sort over
            // start_datetime/id order.
            ->orderBy('events.start_datetime')->orderBy('events.id');
    }

    private function applyEventBucket($query, string $bucket): void
    {
        $now = Carbon::now();
        if ($bucket === 'draft') {
            $query->where('status', 'draft');
        } elseif ($bucket === 'upcoming') {
            $query->whereIn('status', ['published', 'flagged'])
                ->where(function ($q) use ($now) {
                    $q->where('end_datetime', '>=', $now)
                        ->orWhere(function ($q2) use ($now) {
                            $q2->whereNull('end_datetime')->where('start_datetime', '>=', $now);
                        });
                });
        } elseif ($bucket === 'past') {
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
        }
    }

    private function getDefaultPreferences(): array
    {
        return [
            'defaultEventFilter' => 'all',
            'defaultDateRange'   => 'last_30_days',
            'expandedEventId'    => null,
            'showActivityFeed'   => true,
            'autoRefreshEnabled' => false,
        ];
    }

    private function formatPreferences(OrganizerDashboardPreferences $prefs): array
    {
        // Rows written before the vocabulary settled (or via the DB
        // default) can hold legacy ranges the update endpoint itself
        // rejects; report the canonical value instead.
        $dateRange = match ($prefs->default_date_range) {
            '7days' => 'last_7_days',
            '30days' => 'last_30_days',
            '90days' => 'last_90_days',
            'all' => 'all_time',
            default => $prefs->default_date_range,
        };

        return [
            'defaultEventFilter' => $prefs->default_event_filter,
            'defaultDateRange'   => $dateRange,
            'expandedEventId'    => $prefs->expanded_event_id !== null
                ? (int) $prefs->expanded_event_id
                : null,
            'showActivityFeed'   => (bool) $prefs->show_activity_feed,
            'autoRefreshEnabled' => (bool) $prefs->auto_refresh_enabled,
        ];
    }
}

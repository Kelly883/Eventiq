<?php

namespace App\Features\Analytics\Controllers;

use App\Features\Analytics\Services\SalesAnalyticsService;
use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use App\Models\Event;
use App\Models\Organizer;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\ValidationException;

/**
 * Organizer sales analytics, aggregated from orders/order_items/
 * payments/refund_requests (see SalesAnalyticsService for semantics).
 *
 * No response caching: aggregates are bounded (<= 366 days, <= 20
 * comparison events) and a stale cache previously served wrong totals
 * (and refresh=false was treated as truthy). The refresh parameter is
 * accepted and ignored.
 *
 * Page views / conversion rate / peak sales hour have no writer
 * anywhere in the system, so they are omitted rather than reported
 * as fake zeros.
 */
class AnalyticsController extends Controller
{
    public function __construct(private SalesAnalyticsService $analytics)
    {
    }

    private function authorizeEventAccess(Request $request, $eventId): Event
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::find($eventId) : null;
        if (!$event) {
            abort(404, 'Event not found');
        }

        try {
            Gate::forUser($user)->authorize('view', $event);
        } catch (\Illuminate\Auth\Access\AuthorizationException $e) {
            abort(403, 'You are not authorized to view this event\'s analytics.');
        }

        return $event;
    }

    private function organizerTimezone(Request $request): ?string
    {
        $user = $request->user();
        $organizer = $user?->organizer ?? Organizer::where('user_id', $user?->id)->first();
        $timezone = $organizer?->timezone;

        return is_string($timezone) && in_array($timezone, \DateTimeZone::listIdentifiers(), true)
            ? $timezone
            : null;
    }

    /**
     * PRD 225 tier filter: ?tier_id must be a tier of this event
     * (422 otherwise, never silently unfiltered).
     */
    private function tierFilter(Request $request, Event $event): ?int
    {
        $raw = $request->query('tier_id', $request->query('tierId'));
        if ($raw === null || $raw === '') {
            return null;
        }
        if (! is_numeric($raw) || (int) $raw <= 0
            || ! \Illuminate\Support\Facades\DB::table('ticket_tiers')
                ->where('id', (int) $raw)->where('event_id', $event->id)->exists()) {
            throw ValidationException::withMessages([
                'tier_id' => 'The selected tier does not belong to this event.',
            ]);
        }

        return (int) $raw;
    }

    private function paginationParam(Request $request, string $key, int $default, int $max): int
    {
        $raw = $request->query($key);
        if ($raw === null || $raw === '') {
            return $default;
        }
        if (! is_numeric($raw) || (int) $raw < 1) {
            throw ValidationException::withMessages([$key => "The {$key} must be a positive integer."]);
        }

        return min($max, (int) $raw);
    }

    /**
     * GET /api/organizer/events/{event}/analytics/summary
     * ?startDate&endDate (YYYY-MM-DD or ISO) &timezone (IANA) &interval=day|week|month
     */
    public function getSummary(Request $request, $eventId)
    {
        $event = $this->authorizeEventAccess($request, $eventId);
        $range = $this->analytics->parseRange($request, $this->organizerTimezone($request));
        $this->logAccess($request, 'summary', (int) $event->id,
            ['start_date' => $range['start_date'], 'end_date' => $range['end_date'], 'interval' => $range['interval']]);
        $tierId = $this->tierFilter($request, $event);
        $aggregate = $this->analytics->aggregate([(int) $event->id], $range, null, $tierId);

        return response()->json(['data' => $this->summaryPayload($event, $range, $aggregate, withTrends: true, tierId: $tierId)]);
    }

    /**
     * GET /api/organizer/events/{event}/analytics/detailed
     * Summary payload plus breakdowns by order status / payment method.
     */
    public function getDetailed(Request $request, $eventId)
    {
        $event = $this->authorizeEventAccess($request, $eventId);
        $range = $this->analytics->parseRange($request, $this->organizerTimezone($request));
        $tierId = $this->tierFilter($request, $event);
        $aggregate = $this->analytics->aggregate([(int) $event->id], $range, null, $tierId);

        $this->logAccess($request, 'detailed', (int) $event->id,
            ['start_date' => $range['start_date'], 'end_date' => $range['end_date'], 'interval' => $range['interval']]);
        $data = $this->summaryPayload($event, $range, $aggregate, withTrends: true, tierId: $tierId);
        $data['breakdowns'] = $this->analytics->breakdowns((int) $event->id, $range);
        $data['tabs'] = $this->analytics->detailedTabs(
            (int) $event->id,
            $event->organizer_id !== null ? (int) $event->organizer_id : null,
            $range,
            $this->paginationParam($request, 'transactions_page', 1, 100000),
            $this->paginationParam($request, 'transactions_per_page', 50, 100),
            $tierId,
        );

        return response()->json(['data' => $data]);
    }

    private function summaryPayload(Event $event, array $range, array $aggregate, bool $withTrends = false, ?int $tierId = null): array
    {
        $payload = [
            'event' => ['id' => (int) $event->id, 'title' => $event->title],
            'range' => $this->analytics->rangePayload($range),
            'totals_by_currency' => $this->analytics->totalsFor($aggregate, (int) $event->id),
            'timeline' => $this->analytics->timelineFor($aggregate, (int) $event->id),
            'tiers' => $this->analytics->tiersFor($aggregate, (int) $event->id),
            // Unfiltered tier list for the filter dropdown (tiers above
            // narrows to the selected tier when tier_id is applied).
            'available_tiers' => \Illuminate\Support\Facades\DB::table('ticket_tiers')
                ->where('event_id', $event->id)->orderBy('name')
                ->get(['id', 'name'])
                ->map(fn ($row) => ['tier_id' => (int) $row->id, 'name' => $row->name])
                ->values()->all(),
            'tier_id' => $tierId,
            // PRD step 143 lastUpdatedAt: aggregates are computed live
            // (no cache), so this is the computation instant.
            'lastUpdatedAt' => now()->toIso8601String(),
        ];
        if ($withTrends) {
            $payload['trends_by_currency'] = $this->trends($event, $range, $payload['totals_by_currency'], $tierId);
        }

        return $payload;
    }

    /**
     * Trend vs the previous period of equal length (PRD step 143),
     * per currency — currencies are never summed. Revenue trend uses
     * net (gross - refunds); tickets trend uses net tickets. A currency
     * present in only one period trends up/down from/to zero; equal
     * values are 'flat'. Conversion/page-view trends are omitted: no
     * page-view writer exists, so they would be fabricated.
     */
    private function trends(Event $event, array $range, array $currentTotals, ?int $tierId = null): array
    {
        $lengthSeconds = $range['end_exclusive_utc']->getTimestamp() - $range['start_utc']->getTimestamp();
        $previousRange = $this->analytics->rangeBetween(
            $range['start_utc']->copy()->subSeconds($lengthSeconds),
            $range['start_utc']->copy(),
            $range['timezone'],
            $range['interval'],
        );
        $previous = collect($this->analytics->totalsFor(
            $this->analytics->aggregate([(int) $event->id], $previousRange, null, $tierId),
            (int) $event->id,
        ))->keyBy('currency');
        $current = collect($currentTotals)->keyBy('currency');

        $trend = fn (float $now, float $before) => abs($now - $before) < 0.005 ? 'flat' : ($now > $before ? 'up' : 'down');

        return $current->keys()->merge($previous->keys())->unique()->sort()->map(function ($currency) use ($current, $previous, $trend) {
            $now = $current->get($currency, ['net' => 0.0, 'net_tickets' => 0]);
            $before = $previous->get($currency, ['net' => 0.0, 'net_tickets' => 0]);

            return [
                'currency' => $currency,
                'revenueTrend' => $trend((float) $now['net'], (float) $before['net']),
                'ticketsTrend' => $trend((float) $now['net_tickets'], (float) $before['net_tickets']),
                'previousNet' => (float) $before['net'],
                'previousNetTickets' => (int) $before['net_tickets'],
            ];
        })->values()->all();
    }

    /**
     * GET /api/organizer/events/{event}/analytics/sales-velocity
     * Orders-based time series. interval=hourly|daily|weekly
     * (day|week also accepted); hourly is bounded to 31 days.
     */
    public function getSalesVelocity(Request $request, $eventId)
    {
        $event = $this->authorizeEventAccess($request, $eventId);

        // PRD names the param granularity=hour|day|week; the frontend
        // contract is interval=hourly|daily|weekly. Accept both.
        $rawInterval = $request->query('interval', $request->query('granularity', 'daily'));
        $interval = is_string($rawInterval)
            ? (['hourly' => 'hour', 'daily' => 'day', 'weekly' => 'week', 'day' => 'day', 'week' => 'week', 'hour' => 'hour'][$rawInterval] ?? null)
            : null;
        if ($interval === null) {
            throw ValidationException::withMessages(['interval' => 'The interval must be hourly, daily, or weekly.']);
        }

        $range = $this->analytics->parseRange($request, $this->organizerTimezone($request), withInterval: false);
        if ($interval === 'hour'
            && $range['end_exclusive_utc']->getTimestamp() - $range['start_utc']->getTimestamp() > 31 * 86400) {
            throw ValidationException::withMessages(['endDate' => 'Hourly sales velocity is limited to a 31-day range.']);
        }

        $this->logAccess($request, 'sales-velocity', (int) $event->id,
            ['start_date' => $range['start_date'], 'end_date' => $range['end_date'], 'interval' => $interval]);
        $aggregate = $this->analytics->aggregate([(int) $event->id], $range, $interval, $this->tierFilter($request, $event));
        $rows = collect($this->analytics->timelineFor($aggregate, (int) $event->id))
            ->map(fn ($row) => [
                'date' => $row['bucket'],
                'currency' => $row['currency'],
                'ticketsSold' => $row['tickets_sold'],
                'revenue' => $row['gross'],
                'refunds' => $row['refunds'],
                'net' => $row['net'],
                'netTickets' => $row['net_tickets'],
            ])->values();

        // PRD step 143 shape, additive to the frontend contract above:
        // cumulative sales/revenue per currency across the period.
        $cumulative = [];
        $dataPoints = $rows->map(function ($row) use (&$cumulative) {
            $c = $row['currency'];
            $cumulative[$c] = [
                'sales' => ($cumulative[$c]['sales'] ?? 0) + $row['netTickets'],
                'revenue' => round(($cumulative[$c]['revenue'] ?? 0) + $row['net'], 2),
            ];

            return [
                'timestamp' => $row['date'],
                'currency' => $c,
                'cumulativeSales' => $cumulative[$c]['sales'],
                'cumulativeRevenue' => $cumulative[$c]['revenue'],
                'periodSales' => $row['netTickets'],
                'periodRevenue' => $row['net'],
            ];
        })->values();

        return response()->json([
            'success' => true,
            'interval' => $rawInterval,
            'granularity' => $interval,
            'range' => $this->analytics->rangePayload(array_merge($range, ['interval' => $interval])),
            'startDate' => $range['start_date'],
            'endDate' => $range['end_date'],
            'data' => $rows,
            'dataPoints' => $dataPoints,
            'hasData' => $rows->isNotEmpty(),
            'aggregated_on_server' => true,
            'lastUpdatedAt' => now()->toIso8601String(),
        ]);
    }


    /** PRD 282: audit every analytics access (who, event, filters). */
    private function logAccess(Request $request, string $view, ?int $eventId, array $filters = []): void
    {
        app(AuditLogService::class)->log('analytics.viewed', 'event', $eventId, array_merge(
            ['view' => $view], $filters), $request->user()?->id);
    }

    /**
     * GET /api/organizer/analytics/events-list (PRD 282)
     * The organizer's own events (id/title/status only), bounded.
     */
    public function getEventsList(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }
        $query = Event::query();
        if (!$user->hasRole('admin')) {
            $organizer = $user->organizer ?? Organizer::where('user_id', $user->id)->first();
            $organizer ? $query->where('organizer_id', $organizer->id) : $query->whereRaw('1 = 0');
        }
        $events = $query->orderByDesc('created_at')->orderByDesc('id')
            ->limit(100)->get(['id', 'title', 'status']);
        $this->logAccess($request, 'events-list', null, ['count' => $events->count()]);

        return response()->json(['data' => $events->map(fn ($e) => [
            'id' => (int) $e->id, 'title' => $e->title, 'status' => $e->status,
        ])->values()]);
    }

    /**
     * GET /api/organizer/analytics/comparison
     * ?event_ids=1,2 (optional; default the organizer's 20 most recent
     * events) plus the usual range params. Events outside the
     * organizer's scope are excluded, never leaked.
     */
    public function getComparison(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        $range = $this->analytics->parseRange($request, $this->organizerTimezone($request), withInterval: false);

        $query = Event::query();
        if (!$user->hasRole('admin')) {
            $organizer = $user->organizer ?? Organizer::where('user_id', $user->id)->first();
            $organizer
                ? $query->where('organizer_id', $organizer->id)
                : $query->whereRaw('1 = 0');
        }

        $requestedIds = $this->parseEventIds($request);
        if ($requestedIds !== null) {
            $query->whereIn('id', $requestedIds);
        }
        $events = $query->orderByDesc('created_at')->orderByDesc('id')
            ->limit(SalesAnalyticsService::MAX_COMPARISON_EVENTS)
            ->get(['id', 'title']);

        $this->logAccess($request, 'comparison', null,
            ['start_date' => $range['start_date'], 'end_date' => $range['end_date'],
             'event_ids' => $events->pluck('id')->map(fn ($id) => (int) $id)->all()]);
        $aggregate = $this->analytics->aggregate(
            $events->pluck('id')->map(fn ($id) => (int) $id)->all() ?: [0],
            $range
        );

        return response()->json(['data' => [
            'range' => $this->analytics->rangePayload($range, withInterval: false),
            'events' => $events->map(fn ($event) => [
                'event_id' => (int) $event->id,
                'title' => $event->title,
                'totals_by_currency' => $this->analytics->totalsFor($aggregate, (int) $event->id),
            ])->values(),
        ]]);
    }

    /** @return int[]|null */
    private function parseEventIds(Request $request): ?array
    {
        $raw = $request->query('event_ids', $request->query('eventIds'));
        if ($raw === null || $raw === '') {
            return null;
        }
        $parts = is_array($raw) ? $raw : explode(',', (string) $raw);
        $ids = [];
        foreach ($parts as $part) {
            $part = trim((string) $part);
            if ($part === '') {
                continue;
            }
            if (!ctype_digit($part)) {
                throw ValidationException::withMessages(['event_ids' => 'The event_ids must be a comma-separated list of event ids.']);
            }
            $ids[] = (int) $part;
        }
        $ids = array_values(array_unique($ids));
        if (count($ids) > SalesAnalyticsService::MAX_COMPARISON_EVENTS) {
            throw ValidationException::withMessages([
                'event_ids' => 'At most ' . SalesAnalyticsService::MAX_COMPARISON_EVENTS . ' events can be compared.',
            ]);
        }

        return $ids;
    }

    /**
     * GET /api/organizer/events/{event}/analytics/export?format=csv|json
     * Timeline + tier rows as CSV (default) or JSON. Ownership-checked,
     * audit-logged, range-bounded, formula-injection escaped (CSV).
     */
    public function export(Request $request, $eventId)
    {
        $event = $this->authorizeEventAccess($request, $eventId);
        $range = $this->analytics->parseRange($request, $this->organizerTimezone($request));
        $aggregate = $this->analytics->aggregate([(int) $event->id], $range);

        $rows = [['section', 'bucket', 'tier_id', 'tier_name', 'currency', 'gross', 'refunds', 'net', 'tickets_sold', 'tickets_refunded', 'net_tickets']];
        foreach ($this->analytics->timelineFor($aggregate, (int) $event->id) as $row) {
            $rows[] = ['timeline', $row['bucket'], '', '', $row['currency'],
                $this->csvMoney($row['gross']), $this->csvMoney($row['refunds']), $this->csvMoney($row['net']),
                $row['tickets_sold'], $row['tickets_refunded'], $row['net_tickets']];
        }
        foreach ($this->analytics->tiersFor($aggregate, (int) $event->id) as $row) {
            $rows[] = ['tier', '', $row['tier_id'], $row['name'], $row['currency'],
                $this->csvMoney($row['gross']), $this->csvMoney($row['refunds']), $this->csvMoney($row['net']),
                $row['tickets_sold'], $row['tickets_refunded'], $row['net_tickets']];
        }

        $format = strtolower((string) $request->query('format', 'csv'));
        if (! in_array($format, ['csv', 'json'], true)) {
            throw ValidationException::withMessages([
                'format' => 'Format must be csv or json.',
            ]);
        }

        if ($format === 'json') {
            app(AuditLogService::class)->log('data_export_requested', 'event', $event->id, [
                'export' => 'event_analytics',
                'format' => 'json',
                'start_date' => $range['start_date'],
                'end_date' => $range['end_date'],
                'timezone' => $range['timezone'],
                'interval' => $range['interval'],
            ], $request->user()?->id);

            $filename = "analytics-event-{$event->id}-{$range['start_date']}-{$range['end_date']}.json";
            $header = array_shift($rows);
            $records = array_map(
                fn ($row) => array_combine($header, $row),
                $rows
            );

            return response(json_encode([
                'event_id' => (int) $event->id,
                'range' => $range,
                'rows' => $records,
            ]), 200, [
                'Content-Type' => 'application/json',
                'Content-Disposition' => 'attachment; filename="' . $filename . '"',
            ]);
        }

        $handle = fopen('php://temp', 'r+');
        foreach ($rows as $row) {
            fputcsv($handle, array_map(fn ($cell) => $this->escapeCsvCell($cell), $row));
        }
        rewind($handle);
        $csv = stream_get_contents($handle);
        fclose($handle);

        app(AuditLogService::class)->log('data_export_requested', 'event', $event->id, [
            'export' => 'event_analytics',
            'format' => 'csv',
            'start_date' => $range['start_date'],
            'end_date' => $range['end_date'],
            'timezone' => $range['timezone'],
            'interval' => $range['interval'],
        ], $request->user()?->id);

        $filename = "analytics-event-{$event->id}-{$range['start_date']}-{$range['end_date']}.csv";

        return response($csv, 200, [
            'Content-Type' => 'text/csv; charset=UTF-8',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
        ]);
    }

    private function csvMoney(float $value): string
    {
        return number_format($value, 2, '.', '');
    }

    /** Neutralise spreadsheet formula injection in text cells. */
    private function escapeCsvCell(mixed $cell): mixed
    {
        if (is_string($cell) && $cell !== '' && !is_numeric($cell) && preg_match('/^[=+\-@\t\r]/', $cell)) {
            return "'" . $cell;
        }

        return $cell;
    }
}

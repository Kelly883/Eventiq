<?php

namespace App\Features\Checkout\Http\Controllers;

use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Dashboard\Models\UserDashboardPreference;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

class MyTicketsController extends Controller
{
    private const NON_USABLE_STATUSES = ['void', 'purged', 'refunded', 'cancelled', 'fraud_flagged', 'suspicious'];

    public function index(Request $request)
    {
        $this->authorize('index', Ticket::class);

        $validated = $request->validate([
            'filter' => ['nullable', 'string', 'in:upcoming,past,all'],
            'dateRange' => ['nullable', 'string', 'in:7days,30days,90days,all'],
            'date_range' => ['nullable', 'string', 'in:7days,30days,90days,all'],
            'search' => ['nullable', 'string', 'max:100'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
        ]);

        $filter = $validated['filter'] ?? 'all';
        $dateRange = $validated['dateRange'] ?? $validated['date_range'] ?? 'all';
        $search = $validated['search'] ?? null;
        if ($search === '') {
            $search = null;
        }
        $perPage = $validated['limit'] ?? $validated['per_page'] ?? 20;

        $query = Ticket::select([
                'tickets.id',
                'tickets.ticket_id',
                'tickets.status',
                'tickets.user_id',
                'tickets.event_id',
                'tickets.ticket_tier_id',
                'tickets.checked_in',
                'tickets.checked_in_at',
                'tickets.order_id',
                'tickets.qr_code_data',
                'tickets.refund_status',
                'tickets.attendee_name',
                'tickets.attendee_email',
                'tickets.created_at',
            ])
            ->with([
                'event' => fn ($q) => $q->withoutEagerLoads()->select(['id', 'title', 'start_datetime', 'end_datetime', 'timezone', 'venue_name', 'banner_image_url', 'deleted_at']),
                'ticketTier' => fn ($q) => $q->select(['id', 'name', 'price', 'currency']),
                'deliveryEvents' => fn ($q) => $q->select(['id', 'ticket_id', 'status', 'channel', 'created_at'])->orderByDesc('created_at')->orderByDesc('id'),
                // Fraud hold + refund payload without per-ticket queries.
                'fraudEvents' => fn ($q) => $q->select(['id', 'ticket_id', 'order_id', 'status', 'created_at']),
                'refundRequests' => fn ($q) => $q->select(['id', 'ticket_id', 'status', 'created_at'])->orderByDesc('created_at'),
                'order' => fn ($q) => $q->select(['id', 'status', 'created_at']),
                'order.fraudEvents' => fn ($q) => $q->select(['id', 'ticket_id', 'order_id', 'status', 'created_at']),
            ])
            ->where('tickets.user_id', $request->user()->id);

        $now = now()->toDateTimeString();

        if ($filter === 'upcoming') {
            $query->whereHas('event', fn ($q) => $q->whereRaw('COALESCE(events.end_datetime, events.start_datetime) > ?', [$now]));
        } elseif ($filter === 'past') {
            $query->whereHas('event', fn ($q) => $q->whereRaw('COALESCE(events.end_datetime, events.start_datetime) <= ?', [$now]));
        }

        $rangeDays = ['7days' => 7, '30days' => 30, '90days' => 90][$dateRange] ?? null;
        if ($rangeDays !== null) {
            $from = now()->subDays($rangeDays)->toDateTimeString();
            $to = now()->addDays($rangeDays)->toDateTimeString();
            $query->whereHas('event', fn ($q) => $q->whereRaw('COALESCE(events.start_datetime, events.end_datetime) BETWEEN ? AND ?', [$from, $to]));
        }

        if ($search) {
            $escaped = str_replace(['!', '%', '_'], ['!!', '!%', '!_'], Str::lower($search));
            $pattern = '%' . $escaped . '%';
            $query->where(function ($q) use ($pattern) {
                $q->whereRaw("LOWER(tickets.ticket_id) LIKE ? ESCAPE '!'", [$pattern])
                    ->orWhereHas('event', fn ($eq) => $eq->whereRaw("LOWER(events.title) LIKE ? ESCAPE '!'", [$pattern]));
            });
        }

        // PRD 204: grouped chronologically — upcoming events first
        // (soonest first), then past events (most recent first).
        $query->join('events', 'events.id', '=', 'tickets.event_id')
            ->orderByRaw('CASE WHEN COALESCE(events.end_datetime, events.start_datetime) > ? THEN 0 ELSE 1 END', [$now])
            ->orderByRaw('CASE WHEN COALESCE(events.end_datetime, events.start_datetime) > ? THEN events.start_datetime END ASC', [$now])
            ->orderByDesc('events.start_datetime')
            ->orderBy('tickets.created_at')
            ->orderBy('tickets.id');

        $tickets = $query->paginate($perPage);

        // Batch refund policies for the page's events (no N+1).
        $policies = \App\Features\Refunds\Models\RefundPolicy::whereIn('event_id', $tickets->pluck('event_id')->unique())
            ->where('is_active', true)->orderByDesc('created_at')->get()->groupBy('event_id')
            ->map(fn ($group) => $group->first());

        $mapped = $tickets->map(function (Ticket $t) use ($policies) {
                $eligibility = $t->refundEligibility($policies->get($t->event_id), true);

                return [
                'id' => $t->id,
                'ticket_id' => $t->ticket_id,
                'code' => $t->ticket_id,
                'order_id' => $t->order_id,
                'status' => $t->status,
                'tier_name' => $t->ticketTier->name ?? null,
                'tier_price' => $t->ticketTier->price ?? null,
                'tier_currency' => $t->ticketTier->currency ?? null,
                'delivery_status' => $t->deliveryEvents->first()?->status,
                'ticket_tier_id' => $t->ticket_tier_id,
                'event_id' => $t->event_id,
                'event_name' => $t->event->title ?? null,
                'event_start' => $t->event->start_datetime?->toIso8601String(),
                'event_end' => $t->event->end_datetime?->toIso8601String(),
                'event_timezone' => $t->event->timezone ?? null,
                'event_venue' => $t->event->venue_name ?? null,
                'event_image' => $t->event->banner_image_url ?? null,
                'attendee_name' => $t->attendee_name,
                'attendee_email' => $t->attendee_email,
                // QR withheld server-side while fraud-held (the
                // frontend also nulls it, but the API must not leak it).
                'qr_code_data' => $t->qrPayloadForOwner(),
                'qr_code' => $t->qrPayloadForOwner(),
                // Removed: generic nonexistent URL, identical for
                // every ticket. qr_code_data is canonical.
                'qr_verify_url' => null,
                'qr_verification_url' => null,
                'display_status' => $t->displayStatus(),
                'fraud_held' => $t->fraudHeld(),
                'refund_status' => $eligibility['refund_status'],
                'refund_request_id' => $eligibility['refund_request_id'],
                'refund_eligible' => $eligibility['eligible'],
                'refund_eligibility' => $eligibility,
                'checked_in' => (bool) $t->checked_in,
                'checked_in_at' => $t->checked_in_at?->toIso8601String(),
                'created_at' => $t->created_at?->toIso8601String(),
                ];
            });

        return response()->json([
            'data' => $mapped,
            // PRD steps 147/150 vocabulary: flat list + page grouping
            // by event (grouping covers the returned page; pagination
            // stays ticket-level so meta.total is exact).
            'tickets' => $mapped,
            'grouped_by_event' => $mapped->groupBy('event_id')
                ->map(fn ($group, $eventId) => [
                    'event_id' => $eventId !== '' ? (int) $eventId : null,
                    'event_name' => $group->first()['event_name'] ?? null,
                    'event_start' => $group->first()['event_start'] ?? null,
                    'event_timezone' => $group->first()['event_timezone'] ?? null,
                    'tickets' => $group->values(),
                ])->values(),
            'total' => $tickets->total(),
            'page' => $tickets->currentPage(),
            'limit' => $tickets->perPage(),
            'meta' => [
                'total' => $tickets->total(),
                'per_page' => $tickets->perPage(),
                'current_page' => $tickets->currentPage(),
                'last_page' => $tickets->lastPage(),
                'filter' => $filter,
                'date_range' => $dateRange,
                'search' => $search,
            ],
        ]);
    }

    private function usableTicketStatusesQuery($query, string $column = 'tickets.status')
    {
        // Refunded tickets are status=void + refund_status=refunded in
        // the refund flow, but exclude on refund_status too so a
        // refunded/charged-back ticket never counts even if its
        // status was not flipped.
        $refundColumn = str_contains($column, '.')
            ? substr($column, 0, strrpos($column, '.') + 1) . 'refund_status'
            : 'refund_status';

        $blocking = "'" . implode("','", \App\Features\Fraud\Models\FraudEvent::BLOCKING_STATUSES) . "'";

        return $query->where(function ($q) use ($column) {
            $q->whereNull($column)
                ->orWhereNotIn($column, self::NON_USABLE_STATUSES);
        })->where(function ($q) use ($refundColumn) {
            $q->whereNull($refundColumn)
                ->orWhereNotIn($refundColumn, ['refunded', 'fully_refunded', 'charged_back', 'voided']);
        })->whereRaw(
            "NOT EXISTS (SELECT 1 FROM fraud_events WHERE fraud_events.status IN ({$blocking})"
            . " AND (fraud_events.ticket_id = tickets.id"
            . " OR (tickets.order_id IS NOT NULL AND fraud_events.order_id = tickets.order_id)))"
        );
    }

    public function dashboardOverview(Request $request)
    {
        $user = $request->user();

        $cacheKey = 'dashboard-overview:' . $user->id;
        $data = Cache::remember($cacheKey, 30, function () use ($user) {
            $now = now()->toDateTimeString();
            // One standard everywhere in this overview: "upcoming"
            // means not yet ended (COALESCE(end, start) > now), so
            // an event happening right now counts, lists first
            // (earliest start), and is labelled happening-now.
            $isHappeningNow = function ($start, $end) use ($now) {
                if (!$start) {
                    return false;
                }
                $nowAt = \Carbon\Carbon::parse($now);

                return \Carbon\Carbon::parse($start)->lte($nowAt)
                    && \Carbon\Carbon::parse($end ?: $start)->gt($nowAt);
            };

            $statsQuery = Ticket::where('tickets.user_id', $user->id)
                ->selectRaw('COUNT(*) as total')
                ->selectRaw('SUM(CASE WHEN tickets.checked_in THEN 1 ELSE 0 END) as checked_in')
                ->selectRaw('SUM(CASE WHEN EXISTS (SELECT 1 FROM events WHERE events.id = tickets.event_id AND events.deleted_at IS NULL AND COALESCE(events.end_datetime, events.start_datetime) > ?) THEN 1 ELSE 0 END) as upcoming', [$now])
                ->selectRaw('SUM(CASE WHEN EXISTS (SELECT 1 FROM events WHERE events.id = tickets.event_id AND events.deleted_at IS NULL AND COALESCE(events.end_datetime, events.start_datetime) <= ?) THEN 1 ELSE 0 END) as past', [$now]);
            $stats = $this->usableTicketStatusesQuery($statsQuery)->first();

            $nextUpcomingQuery = Ticket::where('tickets.user_id', $user->id)
                ->whereHas('event', fn ($q) => $q->whereRaw('COALESCE(events.end_datetime, events.start_datetime) > ?', [$now]))
                ->with(['event' => fn ($q) => $q->withoutEagerLoads()->select(['id', 'title', 'start_datetime', 'end_datetime', 'timezone', 'venue_name', 'banner_image_url', 'deleted_at'])])
                ->join('events', 'events.id', '=', 'tickets.event_id')
                ->orderBy('events.start_datetime', 'asc')
                ->orderBy('tickets.id', 'asc')
                ->select(['tickets.id', 'tickets.event_id']);
            $nextUpcomingEvent = $this->usableTicketStatusesQuery($nextUpcomingQuery)->first();

            $recentQuery = Ticket::select(['id', 'event_id', 'ticket_id', 'ticket_tier_id', 'status', 'created_at'])
                ->where('user_id', $user->id)
                ->with([
                    'event' => fn ($q) => $q->withoutEagerLoads()->select(['id', 'title', 'start_datetime', 'end_datetime', 'timezone', 'venue_name', 'banner_image_url', 'deleted_at']),
                    'ticketTier' => fn ($q) => $q->select(['id', 'name']),
                    'deliveryEvents' => fn ($q) => $q->select(['id', 'ticket_id', 'status', 'created_at'])->orderByDesc('created_at')->orderByDesc('id'),
                ])
                ->orderBy('created_at', 'desc')
                ->orderBy('id', 'desc')
                ->limit(5);
            $recentActivity = $this->usableTicketStatusesQuery($recentQuery, 'status')
                ->get()
                ->map(fn ($t) => [
                    'id' => $t->id,
                    'event_name' => $t->event->title ?? null,
                    'ticket_id' => $t->ticket_id,
                    'status' => $t->status,
                    'tier_name' => $t->ticketTier->name ?? null,
                    'delivery_status' => $t->deliveryEvents->first()?->status,
                    'purchased_at' => $t->created_at?->toIso8601String(),
                ]);

            $upcomingEvents = Ticket::where('tickets.user_id', $user->id)
                ->join('events', 'events.id', '=', 'tickets.event_id')
                ->whereNull('events.deleted_at')
                ->whereRaw('COALESCE(events.end_datetime, events.start_datetime) > ?', [$now])
                ->groupBy('events.id', 'events.title', 'events.start_datetime', 'events.end_datetime', 'events.timezone', 'events.venue_name', 'events.banner_image_url')
                ->orderBy('events.start_datetime', 'asc')
                ->orderBy('events.id', 'asc')
                ->limit(10)
                ->selectRaw('events.id as id, events.title as title, events.start_datetime as start_datetime, events.end_datetime as end_datetime, events.timezone as timezone, events.venue_name as venue_name, events.banner_image_url as banner_image_url, COUNT(*) as ticket_count');
            $upcomingEvents = $this->usableTicketStatusesQuery($upcomingEvents)
                ->get()
                ->map(fn ($row) => [
                    'id' => $row->id,
                    'title' => $row->title,
                    'starts_at' => $row->start_datetime
                        ? \Carbon\Carbon::parse($row->start_datetime)->toIso8601String()
                        : null,
                    'ends_at' => $row->end_datetime
                        ? \Carbon\Carbon::parse($row->end_datetime)->toIso8601String()
                        : null,
                    'is_happening_now' => $isHappeningNow($row->start_datetime, $row->end_datetime),
                    'timezone' => $row->timezone ?? null,
                    'venue_name' => $row->venue_name,
                    // Raw DB row bypasses the Event accessor: apply
                    // the same dead-legacy-URL normalization.
                    'banner_image_url' => \App\Support\BannerUrl::publicUrl($row->banner_image_url),
                    'image' => \App\Support\BannerUrl::publicUrl($row->banner_image_url),
                    'ticket_count' => (int) $row->ticket_count,
                ]);

            // PRD step 150 totalSpent: net paid (success/partially
            // refunded payments minus refunds), exact to the minor
            // unit via integer kobo arithmetic on decimal strings.
            $paidRows = \App\Features\Checkout\Models\Payment::where('user_id', $user->id)
                ->whereIn('status', ['success', 'partially_refunded'])
                ->get(['amount', 'refunded_amount', 'currency']);
            // Never sum across currencies: totals are grouped per
            // currency; the legacy totalSpent/currency pair reports
            // the first currency only, totalSpentByCurrency is exact.
            $spentMinorByCurrency = [];
            foreach ($paidRows as $row) {
                $code = strtoupper((string) ($row->currency ?: config('payment.currency', 'NGN')));
                $spentMinorByCurrency[$code] = ($spentMinorByCurrency[$code] ?? 0)
                    + (int) round((float) $row->amount * 100)
                    - (int) round((float) ($row->refunded_amount ?? 0) * 100);
            }
            ksort($spentMinorByCurrency);
            $totalSpentByCurrency = collect($spentMinorByCurrency)
                ->map(fn ($minor, $code) => ['currency' => $code, 'total' => round($minor / 100, 2)])
                ->values()->all();
            $configuredCurrency = strtoupper((string) config('payment.currency', 'NGN'));
            $primaryCurrency = isset($spentMinorByCurrency[$configuredCurrency])
                ? $configuredCurrency
                : ($totalSpentByCurrency[0]['currency'] ?? $configuredCurrency);
            $totalSpentMinor = $spentMinorByCurrency[$primaryCurrency] ?? 0;
            $distinctEvents = fn (string $op) => $this->usableTicketStatusesQuery(
                Ticket::where('tickets.user_id', $user->id)
                    ->join('events', 'events.id', '=', 'tickets.event_id')
                    ->whereNull('events.deleted_at')
                    ->whereRaw("COALESCE(events.end_datetime, events.start_datetime) {$op} ?", [$now])
            )->distinct()->count('tickets.event_id');

            // PRD 176 recommendations: real not-yet-ended public
            // events the user does not already hold a usable ticket
            // for. Only usable tickets exclude: a void, refunded or
            // cancelled holder can be recommended the event again.
            $heldEventIds = $this->usableTicketStatusesQuery(
                Ticket::where('tickets.user_id', $user->id)
            )->distinct()->pluck('tickets.event_id');
            $recommendations = \App\Models\Event::query()->publiclyVisible()
                ->whereRaw('COALESCE(events.end_datetime, events.start_datetime) > ?', [$now])
                ->whereNotIn('events.id', $heldEventIds)
                ->orderBy('events.start_datetime')->orderBy('events.id')->limit(10)
                ->get(['events.id', 'events.title', 'events.start_datetime', 'events.end_datetime', 'events.timezone', 'events.venue_name', 'events.banner_image_url'])
                ->map(fn ($e) => [
                    'id' => $e->id, 'title' => $e->title,
                    'start_datetime' => $e->start_datetime?->toIso8601String(),
                    'end_datetime' => $e->end_datetime?->toIso8601String(),
                    'is_happening_now' => $isHappeningNow($e->start_datetime, $e->end_datetime),
                    'timezone' => $e->timezone ?? null,
                    'venue_name' => $e->venue_name, 'image' => $e->banner_image_url,
                ]);

            return [
                'recommendations' => $recommendations,
                'upcoming_events' => $upcomingEvents,
                'totalTickets' => (int) ($stats->total ?? 0),
                'upcomingEventsCount' => $distinctEvents('>'),
                'pastEventsCount' => $distinctEvents('<='),
                'totalSpent' => round($totalSpentMinor / 100, 2),
                'total_spent' => round($totalSpentMinor / 100, 2),
                'currency' => $primaryCurrency,
                'totalSpentByCurrency' => $totalSpentByCurrency,
                'upcomingTickets' => (int) ($stats->upcoming ?? 0),
                'pastTickets' => (int) ($stats->past ?? 0),
                'checkedIn' => (int) ($stats->checked_in ?? 0),
                'nextUpcomingEvent' => $nextUpcomingEvent?->event ? [
                    'id' => $nextUpcomingEvent->event->id,
                    'title' => $nextUpcomingEvent->event->title,
                    'start_datetime' => $nextUpcomingEvent->event->start_datetime?->toIso8601String(),
                    'end_datetime' => $nextUpcomingEvent->event->end_datetime?->toIso8601String(),
                    'is_happening_now' => $isHappeningNow(
                        $nextUpcomingEvent->event->start_datetime,
                        $nextUpcomingEvent->event->end_datetime
                    ),
                    'timezone' => $nextUpcomingEvent->event->timezone ?? null,
                    'venue' => $nextUpcomingEvent->event->venue_name,
                    'venue_name' => $nextUpcomingEvent->event->venue_name,
                    'banner_image_url' => $nextUpcomingEvent->event->banner_image_url,
                    'image' => $nextUpcomingEvent->event->banner_image_url,
                    'ticket_count' => (int) ($upcomingEvents->firstWhere('id', $nextUpcomingEvent->event->id)['ticket_count'] ?? 1),
                ] : null,
                'recentActivity' => $recentActivity,
            ];
        });

        return response()->json([
            'data' => $data,
        ]);
    }

    public function dashboardPreferences(Request $request)
    {
        $prefs = UserDashboardPreference::firstOrCreateForUser($request->user());

        return response()->json([
            'data' => [
                'default_ticket_filter' => $prefs->default_ticket_filter ?: 'all',
                'default_date_range' => $prefs->default_date_range ?: '30days',
                'show_recommendations' => (bool) $prefs->show_recommendations,
                'show_activity_feed' => (bool) $prefs->show_activity_feed,
                'auto_refresh_enabled' => (bool) $prefs->auto_refresh_enabled,
                // PRD step 150 camelCase vocabulary.
                'defaultTicketFilter' => $prefs->default_ticket_filter ?: 'all',
                'defaultDateRange' => $prefs->default_date_range ?: '30days',
                'showRecommendations' => (bool) $prefs->show_recommendations,
                'showActivityFeed' => (bool) $prefs->show_activity_feed,
                'autoRefreshEnabled' => (bool) $prefs->auto_refresh_enabled,
            ],
        ]);
    }

    public function updateDashboardPreferences(Request $request)
    {
        $aliases = [
            'defaultTicketFilter' => 'default_ticket_filter',
            'defaultDateRange' => 'default_date_range',
            'showRecommendations' => 'show_recommendations',
            'showActivityFeed' => 'show_activity_feed',
            'autoRefreshEnabled' => 'auto_refresh_enabled',
        ];
        $normalized = [];
        foreach ($aliases as $camel => $snake) {
            if ($request->has($camel) && !$request->has($snake)) {
                $normalized[$snake] = $request->input($camel);
            }
        }
        if ($normalized !== []) {
            $request->merge($normalized);
        }

        // PRD 287: reject unknown fields (incl. a smuggled user_id
        // naming someone else) instead of silently ignoring them.
        $allowed = array_merge(array_keys($aliases), [
            'default_ticket_filter', 'default_date_range', 'show_recommendations',
            'show_activity_feed', 'auto_refresh_enabled',
        ]);
        $unknown = array_diff(array_keys($request->all()), $allowed);
        if ($unknown !== []) {
            throw \Illuminate\Validation\ValidationException::withMessages(
                collect($unknown)->mapWithKeys(fn ($k) => [$k => 'Unknown preference field.'])->all());
        }

        $validated = $request->validate([
            'default_ticket_filter' => ['nullable', 'string', 'in:all,upcoming,past'],
            'default_date_range' => ['nullable', 'string', 'in:7days,30days,90days,all'],
            'show_recommendations' => ['nullable', 'boolean'],
            'show_activity_feed' => ['nullable', 'boolean'],
            'auto_refresh_enabled' => ['nullable', 'boolean'],
        ]);

        $user = $request->user();

        $prefs = UserDashboardPreference::updatePreferences($user, $validated);

        Cache::forget('dashboard-overview:' . $user->id);

        return response()->json([
            'data' => [
                'default_ticket_filter' => $prefs->default_ticket_filter ?: 'all',
                'default_date_range' => $prefs->default_date_range ?: '30days',
                'show_recommendations' => (bool) $prefs->show_recommendations,
                'show_activity_feed' => (bool) $prefs->show_activity_feed,
                'auto_refresh_enabled' => (bool) $prefs->auto_refresh_enabled,
                // PRD step 150 camelCase vocabulary.
                'defaultTicketFilter' => $prefs->default_ticket_filter ?: 'all',
                'defaultDateRange' => $prefs->default_date_range ?: '30days',
                'showRecommendations' => (bool) $prefs->show_recommendations,
                'showActivityFeed' => (bool) $prefs->show_activity_feed,
                'autoRefreshEnabled' => (bool) $prefs->auto_refresh_enabled,
            ],
        ]);
    }

    public function ticketDetails(Request $request, string $ticketId)
    {
        $isUuid = Str::isUuid($ticketId);
        // Issued codes are TCK-<uuid>; legacy TKT- codes still resolve.
        $isTicketCode = (bool) preg_match('/^(TCK|TKT)-[A-Za-z0-9-]+$/i', $ticketId);

        if (!$isUuid && !$isTicketCode) {
            return response()->json([
                'message' => 'Invalid ticket ID format.',
                'errors' => ['ticketId' => ['The ticketId must be a valid UUID or ticket code.']],
            ], 400);
        }

        $ticket = Ticket::select([
                'id',
                'ticket_id',
                'status',
                'user_id',
                'event_id',
                'ticket_tier_id',
                'order_id',
                'attendee_name',
                'attendee_email',
                'qr_code_data',
                'refund_status',
                'checked_in',
                'checked_in_at',
                'checked_in_by',
                'created_at',
            ])
            ->with([
                'checkedInBy' => fn ($q) => $q->select(['id', 'name']),
                'event' => fn ($q) => $q->withoutEagerLoads()->select(['id', 'title', 'start_datetime', 'end_datetime', 'timezone', 'venue_name', 'venue_address', 'banner_image_url', 'organizer_id', 'deleted_at']),
                'event.organizer' => fn ($q) => $q->select(['id', 'displayName', 'avatarUrl']),
                'ticketTier' => fn ($q) => $q->select(['id', 'name', 'price', 'currency']),
                'fraudEvents' => fn ($q) => $q->select(['id', 'ticket_id', 'order_id', 'status', 'created_at']),
                'refundRequests' => fn ($q) => $q->select(['id', 'ticket_id', 'status', 'created_at'])->orderByDesc('created_at'),
                'order' => fn ($q) => $q->select(['id', 'status', 'created_at']),
                'order.fraudEvents' => fn ($q) => $q->select(['id', 'ticket_id', 'order_id', 'status', 'created_at']),
            ])
            // Never compare a TCK- code against the uuid PK (Postgres
            // 500); human codes match case-insensitively.
            ->where(function ($q) use ($ticketId, $isUuid) {
                if ($isUuid) {
                    $q->where('id', $ticketId)
                        ->orWhereRaw('LOWER(ticket_id) = ?', [Str::lower($ticketId)]);
                } else {
                    $q->whereRaw('LOWER(ticket_id) = ?', [Str::lower($ticketId)]);
                }
            })
            ->first();

        if (!$ticket) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        $this->authorize('view', $ticket);

        $user = $request->user();
        if ($user && (string) $ticket->user_id !== (string) $user->id && $user->hasRole('admin')) {
            Log::info('Admin viewed ticket details', [
                'admin_user_id' => $user->id,
                'ticket_pk' => $ticket->id,
                'owner_user_id' => $ticket->user_id,
            ]);
        }

        $deliveryHistory = DeliveryEvent::select([
                'id', 'ticket_id', 'channel', 'status', 'recipient',
                'attempt_count', 'max_attempts', 'last_attempt_at',
                'delivered_at', 'next_retry_at', 'error_message', 'created_at',
            ])
            ->with(['eventData' => fn ($q) => $q->select(['id', 'delivery_event_id', 'error_message'])])
            ->where('ticket_id', $ticket->id)
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->limit(50)
            ->get()
            ->map(fn (DeliveryEvent $d) => [
                'id' => $d->id,
                'channel' => $d->channel,
                'status' => $d->status,
                'recipient' => \App\Features\Delivery\Controllers\DeliveryController::maskRecipient($d->recipient),
                'attempt_count' => $d->attempt_count,
                'max_attempts' => $d->max_attempts,
                'error_message' => $d->error_message ?? $d->eventData?->error_message,
                'last_attempt_at' => $d->last_attempt_at?->toIso8601String(),
                'delivered_at' => $d->delivered_at?->toIso8601String(),
                'next_retry_at' => $d->next_retry_at?->toIso8601String(),
                'created_at' => $d->created_at?->toIso8601String(),
            ]);

        $eligibility = $ticket->refundEligibility();
        $fraudHeld = $ticket->fraudHeld();
        $latestDelivery = $deliveryHistory->first();
        // PRD step 150 related tickets: same order, same owner only
        // (admin viewing another user's ticket still sees that
        // owner's order-mates, never a third party's).
        $relatedTickets = $ticket->order_id
            ? Ticket::where('order_id', $ticket->order_id)
                ->where('user_id', $ticket->user_id)
                ->whereKeyNot($ticket->id)
                ->orderBy('created_at')->limit(50)
                ->get(['id', 'ticket_id', 'status', 'ticket_tier_id', 'event_id'])
                ->map(fn (Ticket $r) => [
                    'id' => $r->id,
                    'ticket_id' => $r->ticket_id,
                    'status' => $r->status,
                    'ticket_tier_id' => $r->ticket_tier_id,
                    'event_id' => $r->event_id,
                ])
            : collect();

        return response()->json([
            'data' => [
                'id' => $ticket->id,
                // PRD step 150 flat vocabulary.
                'eventId' => $ticket->event_id,
                'eventTitle' => $ticket->event->title ?? null,
                'eventDate' => $ticket->event->start_datetime?->toIso8601String(),
                'event_timezone' => $ticket->event->timezone ?? null,
                'tier_price' => $ticket->ticketTier->price ?? null,
                'tier_currency' => $ticket->ticketTier->currency ?? null,
                'eventVenue' => $ticket->event->venue_name ?? null,
                'venue_address' => $ticket->event->venue_address ?? null,
                'eventOrganizer' => $ticket->event?->organizer?->displayName,
                'organizer_avatar_url' => $ticket->event?->organizer?->avatarUrl,
                'checked_in_by_name' => $ticket->checkedInBy?->name,
                'tierId' => $ticket->ticket_tier_id,
                'tierName' => $ticket->ticketTier->name ?? null,
                'purchaseDate' => $ticket->created_at?->toIso8601String(),
                'orderId' => $ticket->order_id,
                'qrCodeData' => $ticket->qrPayloadForOwner(),
                'ticketPdfUrl' => null,
                'deliveryStatus' => $latestDelivery['status'] ?? 'pending',
                'deliveryMethod' => $latestDelivery['channel'] ?? null,
                'deliveryTimestamp' => $latestDelivery['delivered_at'] ?? null,
                'deliveryHistory' => $deliveryHistory,
                'relatedTickets' => $relatedTickets,
                'related_tickets' => $relatedTickets,
                'delivery_status' => $latestDelivery['status'] ?? 'pending',
                'delivery_method' => $latestDelivery['channel'] ?? null,
                'ticket_id' => $ticket->ticket_id,
                'status' => $ticket->status,
                'order_id' => $ticket->order_id,
                'tier_name' => $ticket->ticketTier->name ?? null,
                'attendee_name' => $ticket->attendee_name,
                'attendee_email' => $ticket->attendee_email,
                'qr_code_data' => $ticket->qrPayloadForOwner(),
                'qr_code' => $ticket->qrPayloadForOwner(),
                'qr_verify_url' => null,
                'qr_verification_url' => null,
                'code' => $ticket->ticket_id,
                'display_status' => $ticket->displayStatus(),
                'fraud_held' => $fraudHeld,
                'refund_status' => $eligibility['refund_status'],
                'refund_request_id' => $eligibility['refund_request_id'],
                'refund_eligible' => $eligibility['eligible'],
                'refund_eligibility' => $eligibility,
                'checked_in' => (bool) $ticket->checked_in,
                'checked_in_at' => $ticket->checked_in_at?->toIso8601String(),
                'created_at' => $ticket->created_at?->toIso8601String(),
                'event' => $ticket->event ? [
                    'id' => $ticket->event->id,
                    'title' => $ticket->event->title,
                    'start_datetime' => $ticket->event->start_datetime?->toIso8601String(),
                    'end_datetime' => $ticket->event->end_datetime?->toIso8601String(),
                    'timezone' => $ticket->event->timezone ?? null,
                    'venue_name' => $ticket->event->venue_name,
                    'venue_address' => $ticket->event->venue_address,
                    'banner_image_url' => $ticket->event->banner_image_url,
                    'image' => $ticket->event->banner_image_url,
                ] : null,
                'delivery_history' => $deliveryHistory,
            ],
        ]);
    }
}

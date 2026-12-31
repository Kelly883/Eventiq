<?php

namespace App\Features\Public\Controllers;

use App\Http\Controllers\Controller;
use App\Http\Resources\EventPublicResource;
use App\Models\Event;
use App\Features\Pricing\Models\PricingWindow;
use App\Features\Public\Resources\EventResource;
use Illuminate\Http\Request;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Carbon\Carbon;

/**
 * Features public API (/api/public/events*) -- supported alias of the
 * canonical /api/events* discovery API with identical visibility rules:
 * published + is_public events, not-yet-ended by default, only publicly
 * visible tiers (published/active/not hidden), private organizers
 * minimized, validated params (422, never 500), clamped per_page.
 */
class EventController extends Controller
{
    /**
     * GET /api/public/events
     *
     * Query params: search|q (min 2 chars), category (case-insensitive),
     * date_range (upcoming|today|week|month|custom|past|all),
     * start_date/end_date (custom), min_price/max_price, sort
     * (date|date_desc|price_asc|price_desc|popularity|trending),
     * per_page (clamped 1..50), page, include_past.
     */
    public function index(Request $request): AnonymousResourceCollection|JsonResponse
    {
        $validated = $request->validate([
            'search' => ['sometimes', 'nullable', 'string', 'max:255'],
            'q' => ['sometimes', 'nullable', 'string', 'max:255'],
            'category' => ['sometimes', 'nullable', 'string', 'max:255'],
            'date_range' => ['sometimes', 'nullable', 'string', 'in:upcoming,today,week,month,custom,past,all'],
            'start_date' => ['sometimes', 'nullable', 'date'],
            'end_date' => ['sometimes', 'nullable', 'date'],
            'min_price' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'max_price' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'sort' => ['sometimes', 'nullable', 'string', 'in:date,date_asc,date_desc,upcoming,price_asc,price_desc,popularity,popular,popularity_asc,trending,newest'],
            'per_page' => ['sometimes', 'integer'],
            'page' => ['sometimes', 'integer', 'min:1', 'max:1000'],
            'include_past' => ['sometimes', 'boolean'],
            'location' => ['sometimes', 'nullable', 'string', 'max:255'],
            // PRD step 145 parameter vocabulary (aliases; canonical
            // names win when both are sent).
            'limit' => ['sometimes', 'integer'],
            'dateRange' => ['sometimes', 'nullable', 'string', 'in:upcoming,this-week,this-month,thisWeek,thisMonth,custom,today,week,month,past,all'],
            'priceMin' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'priceMax' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'sortBy' => ['sometimes', 'nullable', 'string', 'in:relevance,date,price,popularity'],
            'sortOrder' => ['sometimes', 'nullable', 'string', 'in:asc,desc'],
            'startDate' => ['sometimes', 'nullable', 'date'],
            'endDate' => ['sometimes', 'nullable', 'date'],
        ]);

        // Normalize PRD aliases into the canonical vocabulary.
        $validated['date_range'] ??= [
            'this-week' => 'week', 'this-month' => 'month', 'thisWeek' => 'week', 'thisMonth' => 'month',
        ][$validated['dateRange'] ?? ''] ?? ($validated['dateRange'] ?? null);
        $validated['min_price'] ??= $validated['priceMin'] ?? null;
        $validated['max_price'] ??= $validated['priceMax'] ?? null;
        $validated['start_date'] ??= $validated['startDate'] ?? null;
        $validated['end_date'] ??= $validated['endDate'] ?? null;
        if (! isset($validated['sort']) && isset($validated['sortBy'])) {
            $order = $validated['sortOrder'] ?? ($validated['sortBy'] === 'popularity' ? 'desc' : 'asc');
            $validated['sort'] = match ($validated['sortBy']) {
                'price' => $order === 'desc' ? 'price_desc' : 'price_asc',
                'popularity' => $order === 'asc' ? 'popularity_asc' : 'popularity',
                default => $order === 'desc' ? 'date_desc' : 'date',
            };
        }

        if (($validated['min_price'] ?? null) !== null && ($validated['max_price'] ?? null) !== null
            && (float) $validated['min_price'] > (float) $validated['max_price']) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'max_price' => 'The maximum price must be greater than or equal to the minimum price.',
            ]);
        }
        if (($validated['date_range'] ?? null) === 'custom') {
            // An unbounded "custom" range previously skipped the
            // not-ended default and listed every past event.
            if (empty($validated['start_date']) && empty($validated['end_date'])) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'start_date' => 'A custom date range requires a start or end date.',
                ]);
            }
            if (! empty($validated['start_date']) && ! empty($validated['end_date'])
                && Carbon::parse($validated['end_date'])->lt(Carbon::parse($validated['start_date']))) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'end_date' => 'The end date must be on or after the start date.',
                ]);
            }
        }

        $query = Event::query()
            ->publiclyVisible()
            ->with($this->publicEagerLoads());

        $search = trim((string) ($validated['search'] ?? $validated['q'] ?? ''));
        if ($search !== '') {
            if (strlen($search) < 2) {
                return response()->json(['message' => 'Search query must be at least 2 characters.'], 400);
            }
            if (strlen($search) > 100) {
                return response()->json(['message' => 'Search query must be at most 100 characters.'], 400);
            }
            $query->search($search);
        }

        if (! empty($validated['category'])) {
            $query->byCategory($validated['category']);
        }

        // Location filter (discovery FilterSidebar): venue name/address
        // substring, case-insensitive on SQLite and Postgres alike.
        $location = trim((string) ($validated['location'] ?? ''));
        if ($location !== '') {
            // Escape LIKE wildcards: '%'/'_' in user input are literal
            // (mirrors the canonical controller), never a match-all.
            $escaped = str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $location);
            $like = '%'.$escaped.'%';
            $query->where(function ($q) use ($like) {
                $q->whereRaw("LOWER(events.venue_name) LIKE LOWER(?) ESCAPE '!'", [$like])
                    ->orWhereRaw("LOWER(events.venue_address) LIKE LOWER(?) ESCAPE '!'", [$like]);
            });
        }

        $dateRange = $validated['date_range'] ?? null;
        if ($dateRange) {
            $this->applyDateRange($query, $dateRange, $validated);
        } elseif (! ($validated['include_past'] ?? false)) {
            $query->notEnded();
        }

        if (($validated['min_price'] ?? null) !== null || ($validated['max_price'] ?? null) !== null) {
            $this->applyPriceRange($query, $validated['min_price'] ?? null, $validated['max_price'] ?? null);
        }

        $this->applySorting($query, $validated['sort'] ?? 'date');

        $perPage = max(1, min((int) ($validated['per_page'] ?? $validated['limit'] ?? 20), 50));

        return EventResource::collection($query->paginate($perPage));
    }

    /**
     * GET /api/public/events/search -- autocomplete, queries >= 2 chars.
     */
    public function search(Request $request): JsonResponse
    {
        $q = $request->query('q');

        if (! is_string($q) || strlen(trim($q)) < 2) {
            return response()->json(['message' => 'Search query must be at least 2 characters.'], 400);
        }
        if (strlen(trim($q)) > 100) {
            return response()->json(['message' => 'Search query must be at most 100 characters.'], 400);
        }

        $results = Event::query()
            ->publiclyVisible()
            ->notEnded()
            ->search(trim($q))
            ->with('organizer:id,displayName,isPublic')
            ->select('id', 'organizer_id', 'title', 'slug', 'category', 'start_datetime', 'end_datetime', 'banner_image_url')
            ->orderBy('start_datetime')
            ->limit(10)
            ->get()
            ->map(fn ($event) => [
                'id' => $event->id,
                'title' => $event->title,
                'slug' => $event->slug,
                'category' => $event->category,
                'start_datetime' => $event->start_datetime,
                'start_date' => $event->start_datetime,
                'date' => $event->start_datetime,
                // Private organizers stay anonymous even in search.
                'organizer' => $event->organizer && $event->organizer->isPublic
                    ? ['id' => $event->organizer->id, 'name' => $event->organizer->displayName]
                    : null,
                'organizer_name' => $event->organizer && $event->organizer->isPublic
                    ? $event->organizer->displayName : null,
                'banner_image_url' => $event->banner_image_url,
                'image_url' => $event->banner_image_url,
            ]);

        return response()->json(['data' => $results]);
    }

    /**
     * GET /api/public/events/filters -- categories + price range from
     * publicly visible tiers of publicly visible upcoming events only
     * (draft/deactivated tier prices must not set the range).
     */
    public function filters(): JsonResponse
    {
        // PRD 274: filter options change infrequently — cache 1 hour
        // server-side and advertise it so CDNs/browsers can too.
        $data = Cache::remember('public_event_filters_v1', 3600, fn () => $this->buildFilters());

        return response()->json(['data' => $data])
            ->header('Cache-Control', 'public, max-age=3600');
    }

    private function buildFilters(): array
    {
        $priceRange = DB::table('ticket_tiers')
            ->join('events', 'ticket_tiers.event_id', '=', 'events.id')
            ->where('events.status', 'published')
            ->where('events.is_public', true)
            ->where('events.end_datetime', '>=', now()->toDateTimeString())
            ->whereNull('events.deleted_at')
            ->where('ticket_tiers.status', 'published')
            ->where('ticket_tiers.is_active', true)
            ->where(function ($q) {
                $q->whereNull('ticket_tiers.is_visible')->orWhere('ticket_tiers.is_visible', true);
            })
            ->whereNull('ticket_tiers.deleted_at')
            ->selectRaw('MIN(ticket_tiers.price) as min_price, MAX(ticket_tiers.price) as max_price')
            ->first();

        return [
                'categories' => Event::publicCategoryCounts(),
                'price_range' => [
                    'min' => $priceRange && $priceRange->min_price !== null ? (float) $priceRange->min_price : 0,
                    'max' => $priceRange && $priceRange->max_price !== null ? (float) $priceRange->max_price : 0,
                ],
                // PRD step 145 hardcoded date-range options (values
                // are the dateRange vocabulary index() accepts).
                'date_ranges' => [
                    ['value' => 'upcoming', 'label' => 'Upcoming'],
                    ['value' => 'this-week', 'label' => 'This week'],
                    ['value' => 'this-month', 'label' => 'This month'],
                    ['value' => 'custom', 'label' => 'Custom range'],
                ],
        ];
    }

    /**
     * GET /api/public/events/{event} -- published + public only.
     */
    public function show(Event $event): EventResource|JsonResponse
    {
        if (! $this->isPubliclyVisible($event)) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        $event->load($this->publicEagerLoads());

        return new EventResource($event);
    }

    /**
     * GET /api/public/events/{event}/pricing
     * Current/next pricing windows (only windows pricing a publicly
     * visible tier, or event-level windows) + visible tiers.
     */
    public function pricing(Event $event): JsonResponse
    {
        if (! $this->isPubliclyVisible($event)) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        $now = Carbon::now();

        $visibleWindow = fn ($q) => $q->where(function ($sub) {
            $sub->whereNull('ticket_category_id')
                ->orWhereExists(function ($exists) {
                    $exists->selectRaw('1')
                        ->from('ticket_tiers')
                        ->whereColumn('ticket_tiers.id', 'pricing_windows.ticket_category_id')
                        ->where('ticket_tiers.status', 'published')
                        ->where('ticket_tiers.is_active', true)
                        ->where(function ($t) {
                            $t->whereNull('ticket_tiers.is_visible')
                                ->orWhere('ticket_tiers.is_visible', true);
                        })
                        ->whereNull('ticket_tiers.deleted_at');
                });
        });

        $currentWindow = PricingWindow::where('event_id', $event->id)
            ->where('is_active', true)
            ->where('start_date_time', '<=', $now)
            ->where('end_date_time', '>=', $now)
            ->whereNull('deleted_at')
            ->where('price', '>', 0)
            ->where(function ($q) {
                $q->whereNull('quantity_limit')
                    ->orWhereRaw('quantity_sold < quantity_limit');
            })
            ->tap($visibleWindow)
            ->orderBy('priority', 'desc')
            ->orderBy('start_date_time')
            ->orderBy('created_at')
            ->orderBy('id')
            ->first();

        $nextWindow = PricingWindow::where('event_id', $event->id)
            ->where('is_active', true)
            ->where('start_date_time', '>', $now)
            ->whereNull('deleted_at')
            ->where('price', '>', 0)
            ->where(function ($q) {
                $q->whereNull('quantity_limit')
                    ->orWhereRaw('quantity_sold < quantity_limit');
            })
            ->tap($visibleWindow)
            ->orderBy('start_date_time', 'asc')
            ->first();

        // PRD step 145 fallback: with no live window, surface the most
        // recent one -- labelled as fallback, never as current, so a
        // stale price cannot be mistaken for a chargeable one.
        $fallbackWindow = $currentWindow ? null : PricingWindow::where('event_id', $event->id)
            ->where('is_active', true)
            ->where('end_date_time', '<', $now)
            ->whereNull('deleted_at')
            ->where('price', '>', 0)
            ->tap($visibleWindow)
            ->orderBy('end_date_time', 'desc')
            ->first();

        $nextChangeAt = collect([
            $currentWindow?->end_date_time,
            $nextWindow?->start_date_time,
        ])->filter(fn ($t) => $t !== null && $t->gt($now))->min();

        $tiers = $event->ticketTiers()
            ->publiclyVisible()
            ->with(['pricingWindows' => fn ($q) => $q
                ->where('is_active', true)
                ->where('end_date_time', '>=', now())
                ->orderBy('start_date_time')])
            ->orderBy('tier_order')->orderBy('id')
            ->limit(100)
            ->get()
            ->map(function ($tier) use ($now) {
                $nextTierWindow = $tier->pricingWindows
                    ->filter(fn ($w) => $w->is_active && $w->start_date_time !== null && $w->start_date_time->gt($now))
                    ->sortBy('start_date_time')->first();

                return EventPublicResource::tierArray($tier) + [
                    'current_price' => $tier->getEffectivePrice(),
                    'next_price_change' => $nextTierWindow ? [
                        'window_id' => $nextTierWindow->id,
                        'price' => (float) $nextTierWindow->price,
                        'start_date_time' => $nextTierWindow->start_date_time,
                        'countdown_seconds' => max(0, $now->diffInSeconds($nextTierWindow->start_date_time, false)),
                    ] : null,
                ];
            });

        return response()->json([
            'data' => [
                'event_id' => $event->id,
                'current_pricing' => $currentWindow ? [
                    'window_id' => $currentWindow->id,
                    'window_name' => $currentWindow->window_name,
                    'price' => (float) $currentWindow->price,
                    'start_date_time' => $currentWindow->start_date_time,
                    'end_date_time' => $currentWindow->end_date_time,
                    'available_quantity' => $currentWindow->available_quantity,
                ] : null,
                'next_pricing' => $nextWindow ? [
                    'window_id' => $nextWindow->id,
                    'window_name' => $nextWindow->window_name,
                    'price' => (float) $nextWindow->price,
                    'start_date_time' => $nextWindow->start_date_time,
                    'end_date_time' => $nextWindow->end_date_time,
                ] : null,
                'fallback_pricing' => $fallbackWindow ? [
                    'window_id' => $fallbackWindow->id,
                    'window_name' => $fallbackWindow->window_name,
                    'price' => (float) $fallbackWindow->price,
                    'start_date_time' => $fallbackWindow->start_date_time,
                    'end_date_time' => $fallbackWindow->end_date_time,
                    'is_fallback' => true,
                ] : null,
                'next_price_change_at' => $nextChangeAt?->toIso8601String(),
                'countdown_seconds' => $nextChangeAt !== null
                    ? max(0, $now->diffInSeconds($nextChangeAt, false)) : null,
                'ticket_tiers' => $tiers,
            ],
        ]);
    }

    /**
     * GET /api/public/events/{event}/related -- legacy alias of the
     * canonical endpoint: same category preferred, then same organizer,
     * published upcoming only.
     */
    public function related(Request $request, Event $event): JsonResponse
    {
        if (! $this->isPubliclyVisible($event)) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        $validated = $request->validate([
            'limit' => ['sometimes', 'integer'],
            'per_page' => ['sometimes', 'integer'],
        ]);
        $limit = max(1, min((int) ($validated['limit'] ?? $validated['per_page'] ?? 6), 24));

        $related = $event->relatedPublic($limit)
            ->map(fn ($e) => [
                'id' => $e->id,
                'title' => $e->title,
                'slug' => $e->slug,
                'start_datetime' => $e->start_datetime,
                'start_date' => $e->start_datetime,
                'end_datetime' => $e->end_datetime,
                'banner_image_url' => $e->banner_image_url,
                'image_url' => $e->banner_image_url,
                'category' => $e->category,
                'venue_name' => $e->venue_name,
                'organizer' => EventPublicResource::organizerArray($e->organizer),
            ])
            ->values();

        return response()->json(['data' => $related]);
    }

    /**
     * GET /api/public/events/category/{category} -- case-insensitive.
     */
    public function byCategory(Request $request, string $category): JsonResponse|AnonymousResourceCollection
    {
        $category = trim(urldecode($category));
        if ($category === '') {
            return response()->json(['message' => 'Invalid category.'], 400);
        }

        $validated = $request->validate([
            'per_page' => ['sometimes', 'integer'],
            'limit' => ['sometimes', 'integer'],
            'page' => ['sometimes', 'integer', 'min:1', 'max:1000'],
            'sort' => ['sometimes', 'nullable', 'string', 'in:date,date_asc,date_desc,popularity,popular,price_asc,price_desc'],
            'sortBy' => ['sometimes', 'nullable', 'string', 'in:relevance,date,price,popularity'],
            'sortOrder' => ['sometimes', 'nullable', 'string', 'in:asc,desc'],
        ]);

        // PRD 274 ACCEPTED-DEVIATION: categories are free-form
        // organizer strings (events.category, validated only as
        // string/max:100 on write; no categories table or config
        // closed set exists, and /categories derives its list from
        // distinct values in the DB). An unknown category is
        // therefore "no such collection" (404 here, empty 200 on
        // the list filter), not a 400 validation failure — a 400
        // would require inventing a closed set and would break
        // existing organizer categories outside it.
        $exists = Event::query()
            ->publiclyVisible()
            ->notEnded()
            ->byCategory($category)
            ->exists();

        if (! $exists) {
            return response()->json(['message' => 'No events found for this category.'], 404);
        }

        $sort = $validated['sort'] ?? null;
        if ($sort === null && isset($validated['sortBy'])) {
            $order = $validated['sortOrder'] ?? ($validated['sortBy'] === 'popularity' ? 'desc' : 'asc');
            $sort = match ($validated['sortBy']) {
                'price' => $order === 'desc' ? 'price_desc' : 'price_asc',
                'popularity' => $order === 'asc' ? 'popularity_asc' : 'popularity',
                default => $order === 'desc' ? 'date_desc' : 'date',
            };
        }

        $query = Event::query()
            ->publiclyVisible()
            ->notEnded()
            ->byCategory($category)
            ->with($this->publicEagerLoads());
        $this->applySorting($query, $sort ?? 'date');
        $events = $query->paginate(max(1, min((int) ($validated['per_page'] ?? $validated['limit'] ?? 20), 50)));

        return EventResource::collection($events)->additional([
            'category' => [
                'id' => strtolower($category),
                'slug' => strtolower($category),
                'name' => ucwords(strtolower($category)),
            ],
        ]);
    }

    /**
     * GET /api/public/categories (legacy) -- flat category list, same
     * shape as GET /api/categories. Callers wanting the price range use
     * GET /api/public/events/filters.
     */
    public function categories(): JsonResponse
    {
        // Cached like filters (audit #60): public, slowly changing.
        $data = Cache::remember('public_categories_v1', 300,
            fn () => Event::publicCategoryCounts()->all());

        return response()->json(['data' => $data]);
    }

    /**
     * GET /api/public/events/{event}/ticket-tiers (legacy) -- publicly
     * visible tiers only.
     */
    public function ticketTiers(Event $event): JsonResponse
    {
        if (! $this->isPubliclyVisible($event)) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        $tiers = $event->ticketTiers()
            ->publiclyVisible()
            ->with(['pricingWindows' => fn ($q) => $q
                ->where('is_active', true)
                ->where('end_date_time', '>=', now())
                ->orderBy('start_date_time')])
            ->orderBy('tier_order')->orderBy('id')
            ->limit(100)
            ->get()
            ->map(fn ($tier) => EventPublicResource::tierArray($tier));

        return response()->json(['data' => $tiers]);
    }

    /**
     * GET /api/public/events/{event}/pricing-windows (legacy) -- active,
     * not-yet-expired windows pricing a publicly visible tier (or
     * event-level windows). Expired windows and windows for
     * draft/deactivated tiers are not public information.
     */
    public function pricingWindows(Event $event): JsonResponse
    {
        if (! $this->isPubliclyVisible($event)) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        $windows = $event->pricingWindows()
            ->where('is_active', true)
            ->where('end_date_time', '>=', now())
            ->where(function ($sub) {
                $sub->whereNull('ticket_category_id')
                    ->orWhereExists(function ($exists) {
                        $exists->selectRaw('1')
                            ->from('ticket_tiers')
                            ->whereColumn('ticket_tiers.id', 'pricing_windows.ticket_category_id')
                            ->where('ticket_tiers.status', 'published')
                            ->where('ticket_tiers.is_active', true)
                            ->where(function ($t) {
                                $t->whereNull('ticket_tiers.is_visible')
                                    ->orWhere('ticket_tiers.is_visible', true);
                            })
                            ->whereNull('ticket_tiers.deleted_at');
                    });
            })
            ->orderBy('start_date_time')
            ->limit(200)
            ->get()
            ->map(fn ($window) => [
                'id' => $window->id,
                'window_name' => $window->window_name,
                'start_date_time' => $window->start_date_time,
                'end_date_time' => $window->end_date_time,
                'price' => $window->price,
                'quantity_limit' => $window->quantity_limit,
                'quantity_sold' => $window->quantity_sold,
                'available_quantity' => $window->available_quantity,
            ]);

        return response()->json(['data' => $windows]);
    }

    /**
     * GET /api/public/events/{event}/analytics (legacy)
     *
     * Unauthenticated, so this must never expose financials. Only
     * availability computed from publicly visible tiers.
     */
    public function analytics(Event $event): JsonResponse
    {
        if (! $this->isPubliclyVisible($event)) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        [$totalCapacity, $availability] = $this->availabilityFigures($event);

        return response()->json([
            'data' => [
                'event_id' => $event->id,
                'capacity' => $totalCapacity,
                'availability' => $availability,
                'is_sold_out' => $availability !== null && $availability <= 0,
                'is_available' => $availability === null || $availability > 0,
            ],
        ]);
    }

    /**
     * GET /api/public/events/{event}/availability (legacy)
     */
    public function availability(Event $event): JsonResponse
    {
        if (! $this->isPubliclyVisible($event)) {
            return response()->json(['message' => 'Event not found'], 404);
        }

        [$totalCapacity, $availability, $totalSold] = $this->availabilityFigures($event);

        return response()->json([
            'data' => [
                'event_id' => $event->id,
                'total_capacity' => $totalCapacity,
                'total_sold' => $totalSold,
                'availability' => $availability,
                'is_available' => $availability === null || $availability > 0,
            ],
        ]);
    }

    // ── Private helpers ───────────────────────────────────────────────

    private function isPubliclyVisible(Event $event): bool
    {
        return $event->status === 'published' && (bool) $event->is_public;
    }

    private function publicEagerLoads(): array
    {
        return [
            'organizer',
            'ticketTiers' => fn ($q) => $q->publiclyVisible()->orderBy('tier_order')->orderBy('id'),
            'ticketTiers.pricingWindows',
        ];
    }

    /**
     * @return array{0: ?int, 1: ?int, 2: int} [capacity, availability, sold]
     *         from publicly visible tiers only; null capacity when any
     *         visible tier is unlimited and the event sets no capacity.
     */
    private function availabilityFigures(Event $event): array
    {
        $tiers = $event->ticketTiers()->publiclyVisible()->get();
        $totalSold = (int) $tiers->sum('sold_count');
        $tierCapacity = $tiers->contains(fn ($tier) => $tier->quantity === null)
            ? null
            : (int) $tiers->sum('quantity');
        $totalCapacity = $event->capacity ?? $tierCapacity;
        $availability = $totalCapacity !== null ? max(0, $totalCapacity - $totalSold) : null;

        return [$totalCapacity, $availability, $totalSold];
    }

    private function applyDateRange($query, string $dateRange, array $validated): void
    {
        $now = Carbon::now();

        switch ($dateRange) {
            case 'upcoming':
                $query->notEnded();
                break;
            case 'today':
                $query->whereDate('events.start_datetime', $now->toDateString());
                break;
            case 'week':
                $query->whereBetween('events.start_datetime', [$now, $now->copy()->addWeek()]);
                break;
            case 'month':
                $query->whereBetween('events.start_datetime', [$now, $now->copy()->addMonth()]);
                break;
            case 'past':
                $query->where('events.end_datetime', '<', $now);
                break;
            case 'all':
                break;
            case 'custom':
                if (! empty($validated['start_date'])) {
                    $query->where('events.start_datetime', '>=', Carbon::parse($validated['start_date']));
                }
                if (! empty($validated['end_date'])) {
                    $query->where('events.start_datetime', '<=', Carbon::parse($validated['end_date']));
                }
                break;
        }
    }

    private function applyPriceRange($query, $minPrice, $maxPrice): void
    {
        $query->whereHas('ticketTiers', function ($q) use ($minPrice, $maxPrice) {
            $q->publiclyVisible();
            if ($minPrice !== null) {
                $q->where('price', '>=', (float) $minPrice);
            }
            if ($maxPrice !== null) {
                $q->where('price', '<=', (float) $maxPrice);
            }
        });
    }

    private function applySorting($query, string $sort): void
    {
        switch ($sort) {
            case 'price_asc':
            case 'price_desc':
                $direction = $sort === 'price_asc' ? 'asc' : 'desc';
                $tierMin = DB::table('ticket_tiers')
                    ->select(['event_id', DB::raw('MIN(price) as min_price')])
                    ->where('status', 'published')
                    ->where('is_active', true)
                    ->where(function ($t) {
                        $t->whereNull('is_visible')->orWhere('is_visible', true);
                    })
                    ->whereNull('deleted_at')
                    ->groupBy('event_id');
                $query->leftJoinSub($tierMin, 'tier_min', fn ($join) => $join->on('tier_min.event_id', '=', 'events.id'))
                    ->orderByRaw('CASE WHEN tier_min.min_price IS NULL THEN 1 ELSE 0 END')
                    ->orderBy('tier_min.min_price', $direction)
                    ->orderBy('events.start_datetime')
                    ->orderBy('events.id');
                break;
            case 'popularity':
            case 'popular':
            case 'popularity_asc':
                // Page views are not tracked; rank by real tickets sold
                // on publicly visible tiers.
                $soldSub = DB::table('ticket_tiers')
                    ->selectRaw('COALESCE(SUM(sold_count), 0)')
                    ->whereColumn('ticket_tiers.event_id', 'events.id')
                    ->where('ticket_tiers.status', 'published')
                    ->where('ticket_tiers.is_active', true)
                    ->where(function ($t) {
                        $t->whereNull('ticket_tiers.is_visible')
                            ->orWhere('ticket_tiers.is_visible', true);
                    })
                    ->whereNull('ticket_tiers.deleted_at');
                $sort === 'popularity_asc'
                    ? $query->orderBy($soldSub)
                    : $query->orderByDesc($soldSub);
                $query->orderBy('events.start_datetime')->orderBy('events.id');
                break;
            case 'trending':
                $query->available()->orderBy('events.start_datetime')->orderBy('events.id');
                break;
            case 'date_desc':
                $query->orderByDesc('events.start_datetime')->orderByDesc('events.id');
                break;
            case 'newest':
                $query->orderByDesc('events.created_at')->orderByDesc('events.id');
                break;
            default: // date / date_asc / upcoming
                $query->orderBy('events.start_datetime')->orderBy('events.id');
        }
    }
}

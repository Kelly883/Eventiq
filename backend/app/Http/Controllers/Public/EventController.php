<?php

namespace App\Http\Controllers\Public;

use App\Http\Controllers\Controller;
use App\Http\Resources\EventPublicResource;
use App\Models\Event;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

/**
 * Canonical public event discovery API.
 *
 *  GET /api/events                 published + public + not-yet-ended by
 *                                  default; ?include_past=1 (or
 *                                  ?date_range=past|all) opts into history.
 *                                  search/q, category (case-insensitive),
 *                                  sort, filter, limit/per_page (clamped
 *                                  1..50) + page, pagination meta.
 *  GET /api/events/{id}            full detail; draft/cancelled/private
 *                                  404; route is whereNumber so a
 *                                  non-numeric id is 404, never 500.
 *  GET /api/events/{id}/related    same category preferred, then same
 *                                  organizer; published upcoming only.
 *  GET /api/categories             category counts (case-collapsed).
 *
 * Invalid query params are 422 via validation -- array category/search,
 * non-integer limit, unknown sort/filter -- never a 500.
 */
class EventController extends Controller
{
    private const SORTS = [
        'upcoming', 'date', 'date_asc', 'date_desc', 'newest',
        'trending', 'popular', 'popularity', 'price_asc', 'price_desc',
    ];

    public function index(Request $request): AnonymousResourceCollection|JsonResponse
    {
        $validated = $request->validate([
            'limit' => ['sometimes', 'integer'],
            'per_page' => ['sometimes', 'integer'],
            'page' => ['sometimes', 'integer', 'min:1', 'max:1000'],
            'category' => ['sometimes', 'nullable', 'string', 'max:255'],
            'search' => ['sometimes', 'nullable', 'string', 'max:255'],
            'q' => ['sometimes', 'nullable', 'string', 'max:255'],
            'sort' => ['sometimes', 'nullable', 'string', 'in:' . implode(',', self::SORTS)],
            'filter' => ['sometimes', 'nullable', 'string', 'in:today,week,month,popular'],
            'date_range' => ['sometimes', 'nullable', 'string', 'in:upcoming,today,week,month,custom,past,all'],
            'start_date' => ['sometimes', 'nullable', 'date'],
            'end_date' => ['sometimes', 'nullable', 'date'],
            'min_price' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'max_price' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'location' => ['sometimes', 'nullable', 'string', 'max:255'],
            'include_past' => ['sometimes', 'boolean'],
            // PRD 274 vocabulary aliases (mirror /events/public/list;
            // canonical names win when both are sent).
            'dateRange' => ['sometimes', 'nullable', 'string', 'in:upcoming,this-week,this-month,thisWeek,thisMonth,custom,today,week,month,past,all'],
            'priceMin' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'priceMax' => ['sometimes', 'nullable', 'numeric', 'min:0'],
            'sortBy' => ['sometimes', 'nullable', 'string', 'in:relevance,date,price,popularity'],
            'sortOrder' => ['sometimes', 'nullable', 'string', 'in:asc,desc'],
            'startDate' => ['sometimes', 'nullable', 'date'],
            'endDate' => ['sometimes', 'nullable', 'date'],
        ]);

        $validated['date_range'] ??= [
            'this-week' => 'week', 'this-month' => 'month',
            'thisWeek' => 'week', 'thisMonth' => 'month',
        ][$validated['dateRange'] ?? ''] ?? ($validated['dateRange'] ?? null);
        $validated['min_price'] ??= $validated['priceMin'] ?? null;
        $validated['max_price'] ??= $validated['priceMax'] ?? null;
        $validated['start_date'] ??= $validated['startDate'] ?? null;
        $validated['end_date'] ??= $validated['endDate'] ?? null;
        if (! isset($validated['sort']) && isset($validated['sortBy'])) {
            $order = $validated['sortOrder'] ?? ($validated['sortBy'] === 'popularity' ? 'desc' : 'asc');
            $validated['sort'] = match ($validated['sortBy']) {
                'price' => $order === 'desc' ? 'price_desc' : 'price_asc',
                'popularity' => $order === 'desc' ? 'popularity' : 'date',
                default => $order === 'desc' ? 'date_desc' : 'date',
            };
        }

        // Step 199: the browse FilterSidebar sends price/location/custom
        // dates to this canonical endpoint. They used to be silently
        // ignored (and date_range=custom 422'd), so the filters looked
        // functional while changing nothing. Mirror the
        // /events/public/list contract, including its 422s.
        if (($validated['min_price'] ?? null) !== null && ($validated['max_price'] ?? null) !== null
            && (float) $validated['min_price'] > (float) $validated['max_price']) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'max_price' => 'The maximum price must be greater than or equal to the minimum price.',
            ]);
        }
        if (($validated['date_range'] ?? null) === 'custom') {
            if (empty($validated['start_date']) && empty($validated['end_date'])) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'start_date' => 'A custom date range requires a start or end date.',
                ]);
            }
            if (! empty($validated['start_date']) && ! empty($validated['end_date'])
                && \Carbon\Carbon::parse($validated['end_date'])->lt(\Carbon\Carbon::parse($validated['start_date']))) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'end_date' => 'The end date must be on or after the start date.',
                ]);
            }
        }

        $perPage = $this->clampPageSize($validated['per_page'] ?? $validated['limit'] ?? 20);

        $query = Event::query()
            ->publiclyVisible()
            ->with($this->publicEagerLoads());

        $includePast = ($validated['include_past'] ?? false)
            || in_array($validated['date_range'] ?? null, ['past', 'all'], true);

        if (($validated['date_range'] ?? null) === 'past') {
            $query->where('events.end_datetime', '<', now());
        } elseif (! $includePast) {
            $query->notEnded();
        }

        if (! empty($validated['category'])) {
            $query->byCategory($validated['category']);
        }

        $search = trim((string) ($validated['search'] ?? $validated['q'] ?? ''));
        if ($search !== '') {
            // PRD 274: same 2..100 bounds as the search endpoint.
            if (strlen($search) < 2) {
                return response()->json(['message' => 'Search query must be at least 2 characters.'], 400);
            }
            if (strlen($search) > 100) {
                return response()->json(['message' => 'Search query must be at most 100 characters.'], 400);
            }
            $query->search($search);
        }

        $filter = $validated['filter'] ?? null;
        $dateRange = $validated['date_range'] ?? null;
        if (in_array($filter, ['today', 'week', 'month'], true)) {
            $query->withinWindow($filter);
        } elseif (in_array($dateRange, ['today', 'week', 'month'], true)) {
            $query->withinWindow($dateRange);
        } elseif ($dateRange === 'custom') {
            if (! empty($validated['start_date'])) {
                $query->where('events.start_datetime', '>=', \Carbon\Carbon::parse($validated['start_date']));
            }
            if (! empty($validated['end_date'])) {
                $end = \Carbon\Carbon::parse($validated['end_date']);
                // A date-only end bound includes that whole day.
                if (strlen(trim((string) $validated['end_date'])) === 10) {
                    $end = $end->endOfDay();
                }
                $query->where('events.start_datetime', '<=', $end);
            }
        }

        $location = trim((string) ($validated['location'] ?? ''));
        if ($location !== '') {
            $escaped = str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $location);
            $like = '%'.$escaped.'%';
            $query->where(function ($q) use ($like) {
                $q->whereRaw("LOWER(events.venue_name) LIKE LOWER(?) ESCAPE '!'", [$like])
                    ->orWhereRaw("LOWER(events.venue_address) LIKE LOWER(?) ESCAPE '!'", [$like]);
            });
        }

        if (($validated['min_price'] ?? null) !== null || ($validated['max_price'] ?? null) !== null) {
            $minPrice = $validated['min_price'] ?? null;
            $maxPrice = $validated['max_price'] ?? null;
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

        $sort = $validated['sort'] ?? ($filter === 'popular' ? 'popular' : 'upcoming');
        $this->applySort($query, $sort);

        return EventPublicResource::collection($query->paginate($perPage));
    }

    public function categories(): JsonResponse
    {
        return response()->json(['data' => Event::publicCategoryCounts()])
            ->header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    }

    /**
     * Homepage bundle: trending + upcoming + categories in ONE request.
     * The homepage previously fired 4-5 parallel API calls; on the free
     * Render instance each Laravel bootstrap costs ~2s and they serialise
     * on shared CPU, so first paint waited on the slowest of five.
     * Cached 60s server-side; public data only.
     */
    public function homepage(): JsonResponse
    {
        $payload = Cache::remember('public:homepage:v1', 60, function () {
            $base = fn () => Event::query()->publiclyVisible()->notEnded()
                ->with($this->publicEagerLoads());
            $trending = $base(); $this->applySort($trending, 'trending');
            $upcoming = $base(); $this->applySort($upcoming, 'upcoming');
            return [
                'trending' => EventPublicResource::collection($trending->limit(3)->get())->resolve(),
                'upcoming' => EventPublicResource::collection($upcoming->limit(10)->get())->resolve(),
                'categories' => Event::publicCategoryCounts(),
            ];
        });
        return response()->json(['data' => $payload])
            ->header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
    }

    public function show(Request $request, int $eventId): EventPublicResource
    {
        $event = Event::query()
            ->publiclyVisible()
            ->with($this->publicEagerLoads())
            ->findOrFail($eventId);

        return new EventPublicResource($event);
    }

    public function related(Request $request, int $eventId): AnonymousResourceCollection
    {
        $validated = $request->validate([
            'limit' => ['sometimes', 'integer'],
            'per_page' => ['sometimes', 'integer'],
        ]);

        $event = Event::query()->publiclyVisible()->findOrFail($eventId);
        $limit = max(1, min((int) ($validated['limit'] ?? $validated['per_page'] ?? 6), 24));

        return EventPublicResource::collection($event->relatedPublic($limit));
    }

    /**
     * Eager loads for public surfaces: only publicly visible tiers, and
     * their pricing windows, so effective prices resolve in memory
     * instead of one window query per tier (list N+1).
     */
    private function publicEagerLoads(): array
    {
        return [
            'organizer',
            'ticketTiers' => fn ($q) => $q->publicEager(),
            // Bounded legacy eager load (#60).
            'ticketTiers.pricingWindows' => fn ($q) => $q->publicEager(),
        ];
    }

    private function clampPageSize($value): int
    {
        return max(1, min((int) $value, 50));
    }

    private function applySort($query, string $sort): void
    {
        switch ($sort) {
            case 'trending':
            case 'popular':
                // No view-count signal exists; available + soonest is the
                // honest proxy rather than an invented metric.
                $query->available()->orderBy('events.start_datetime')->orderBy('events.id');
                break;
            case 'popularity':
                $query->orderByDesc(
                    DB::table('ticket_tiers')
                        ->selectRaw('COALESCE(SUM(sold_count), 0)')
                        ->whereColumn('ticket_tiers.event_id', 'events.id')
                        ->where('ticket_tiers.status', 'published')
                        ->where('ticket_tiers.is_active', true)
                )->orderBy('events.start_datetime')->orderBy('events.id');
                break;
            case 'price_asc':
            case 'price_desc':
                $direction = $sort === 'price_asc' ? 'asc' : 'desc';
                // LEFT JOIN aggregate (not a select alias referenced in
                // ORDER BY, which Postgres rejects inside expressions).
                $tierMin = DB::table('ticket_tiers')
                    ->select(['event_id', DB::raw('MIN(price) as min_price')])
                    ->where('status', 'published')
                    ->where('is_active', true)
                    ->whereNull('deleted_at')
                    ->groupBy('event_id');
                $query->leftJoinSub($tierMin, 'tier_min', fn ($join) => $join->on('tier_min.event_id', '=', 'events.id'))
                    // Events with no visible tier sort last either way.
                    ->orderByRaw('CASE WHEN tier_min.min_price IS NULL THEN 1 ELSE 0 END')
                    ->orderBy('tier_min.min_price', $direction)
                    ->orderBy('events.start_datetime')
                    ->orderBy('events.id');
                break;
            case 'date_desc':
                $query->orderByDesc('events.start_datetime')->orderByDesc('events.id');
                break;
            case 'newest':
                $query->orderByDesc('events.created_at')->orderByDesc('events.id');
                break;
            default: // upcoming / date / date_asc
                $query->orderBy('events.start_datetime')->orderBy('events.id');
        }
    }
}

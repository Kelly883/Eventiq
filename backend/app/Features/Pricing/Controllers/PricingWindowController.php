<?php

namespace App\Features\Pricing\Controllers;

use App\Features\Pricing\Models\PricingWindow;
use App\Features\Pricing\Requests\StorePricingWindowRequest;
use App\Features\Pricing\Requests\UpdatePricingWindowRequest;
use App\Features\Pricing\Resources\PricingWindowResource;
use App\Http\Controllers\Controller;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;

class PricingWindowController extends Controller
{
    /**
     * Maximum number of windows returned by the preview endpoint in a single
     * response. Keeps the grouped payload bounded on pathological events;
     * larger sets should use the paginated index endpoint.
     */
    private const PREVIEW_MAX_WINDOWS = 200;

    public function __construct()
    {
        // Authorization is handled per-method below because this controller
        // does not extend Illuminate\Routing\Controller and therefore does
        // not have the middleware() method required by authorizeResource().
    }

    /**
     * Only the owning organizer (or an admin) may mutate an event's windows.
     */
    private function authorizeEventOwner(Request $request, $event): void
    {
        $user = $request->user();
        // PRD 281: a non-existent event is 404; an existing event owned
        // by someone else is 403 (below).
        abort_unless(\App\Support\IdGuard::isBigintId($event)
            && \App\Models\Event::where('id', $event)->exists(), 404, 'Event not found.');

        if ($user->hasRole('admin') || $user->hasRole('super-admin')) {
            return;
        }

        // Align with Organizer\EventController: accept either the role column
        // or an attached organizer profile, because some seed data populates
        // the legacy `role` string column without filling `role_id`.
        $isOrganizer = $user->hasRole('organizer')
            || (string) $user->getAttribute('role') === 'organizer'
            || (bool) $user->organizer?->id;

        abort_unless($isOrganizer, 403, 'Only organizers can manage pricing windows.');

        $ownsEvent = \App\Support\IdGuard::isBigintId($event) && \App\Models\Event::where('id', $event)
            ->whereHas('organizer', fn ($q) => $q->where('user_id', $user->id))
            ->exists();

        abort_unless($ownsEvent, 403, 'You do not own this event.');
    }

    /**
     * Authorize that the authenticated user can access the event's pricing.
     * Admins/super-admins bypass ownership check. Organizers must own the event.
     */
    private function authorizeEventAccess(Request $request, $event): void
    {
        $user = $request->user();

        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        abort_unless(\App\Support\IdGuard::isBigintId($event)
            && \App\Models\Event::where('id', $event)->exists(), 404, 'Event not found.');

        if ($user->hasRole('admin') || $user->hasRole('super-admin')) {
            return;
        }

        $isOrganizer = $user->hasRole('organizer')
            || (string) $user->getAttribute('role') === 'organizer'
            || (bool) $user->organizer?->id;

        abort_unless($isOrganizer, 403, 'Only organizers can manage pricing windows.');

        $ownsEvent = \App\Support\IdGuard::isBigintId($event) && \App\Models\Event::where('id', $event)
            ->whereHas('organizer', fn ($q) => $q->where('user_id', $user->id))
            ->exists();

        abort_unless($ownsEvent, 403, 'You do not own this event.');
    }

    /**
     * PRD step 141: a window must end no later than the event ends.
     * Checked in the controller (after ownership) rather than the
     * FormRequest so non-owners get 403, never a probing 422.
     * Returns an error response, or null when the end is acceptable.
     */
    private function windowEndExceedsEvent($event, $endDateTime): ?JsonResponse
    {
        $eventEnd = \App\Models\Event::where('id', $event)->value('end_datetime');
        if ($eventEnd && \Carbon\Carbon::parse($endDateTime)->gt(\Carbon\Carbon::parse($eventEnd))) {
            return response()->json([
                'message' => 'The pricing window must end no later than the event ends.',
                'errors' => ['end_date_time' => ['The pricing window must end no later than the event ends.']],
            ], 422);
        }

        return null;
    }

    /**
     * List pricing windows for an event.
     *
     * Query params:
     *   ?active_only=1       — only currently active windows
     *   ?ticket_category_id  — filter by ticket tier
     *   ?include_deleted=1   — include soft-deleted windows (organizers see their own, admins see all)
     *   ?per_page=50         — pagination limit
     */
    public function index(Request $request, $event): AnonymousResourceCollection
    {
        $this->authorizeEventAccess($request, $event);

        $request->validate([
            'categoryId' => ['nullable', 'integer'],
            'ticket_category_id' => ['nullable', 'integer'],
            'per_page' => ['nullable', 'integer', 'min:1'],
            'active_only' => ['nullable', 'boolean'],
            'include_deleted' => ['nullable', 'boolean'],
        ]);

        $includeDeleted = $request->boolean('include_deleted');

        // Only include soft-deleted windows if explicitly requested.
        // Organizers can see their own deleted windows; admins can see all.
        if ($includeDeleted) {
            $query = PricingWindow::forEvent($event)
                ->withTrashed()
                ->with(['event', 'ticketTier']);
        } else {
            $query = PricingWindow::forEvent($event)->with(['event', 'ticketTier']);
        }

        // Optional filters
        if ($request->boolean('active_only')) {
            $query->active();
        }

        // PRD names the filter categoryId; the frontend contract uses
        // ticket_category_id. Accept both (ticket_category_id wins).
        $categoryId = $request->input('ticket_category_id', $request->input('categoryId'));
        if ($categoryId !== null && $categoryId !== '') {
            $query->forTicketTier($categoryId);
        }

        // Priority-then-start ordering is the established product contract
        // (precedence display); PRD's start-only sort is a noted deviation.
        // per_page is capped at the frontend-documented 50.
        $windows = $query->prioritized()->paginate(min(50, max(1, (int) $request->input('per_page', 50))));

        return PricingWindowResource::collection($windows);
    }

    /**
     * Create a new pricing window.
     * Note: quantity_sold is forced to 0 on creation — checkout reserves
     * window quantity atomically at order creation (incrementSold) and
     * releases it on terminal non-paid / full-refund transitions, so it
     * counts paid orders plus live pending reservations.
     */
    public function store(StorePricingWindowRequest $request, $event): JsonResponse
    {
        $this->authorizeEventOwner($request, $event);

        $data = $request->validated();

        // Audit #60: per-event/per-tier caps are enforced
        // atomically inside createWithinCap() below (the old
        // count-then-create check raced concurrent creates).
        if ($error = $this->windowEndExceedsEvent($event, $data['end_date_time'])) {
            return $error;
        }

        $data['event_id'] = $event;
        $data['quantity_sold'] = 0; // Always start at 0, managed atomically via incrementSold()
        // PRD 281: an omitted is_active means active (the overlap check
        // below already assumes so); the column default is 0, which
        // silently created inactive windows that bypassed overlap.
        $data['is_active'] = $request->has('is_active') ? $request->boolean('is_active') : true;

        // Overlap detection: only check when the new window will be active.
        // This runs AFTER ownership verification so unauthorized users cannot
        // probe event pricing data via validation errors.
        $willBeActive = $request->has('is_active') ? $request->boolean('is_active') : true;
        if ($willBeActive) {
            $startDate = $data['start_date_time'];
            $endDate = $data['end_date_time'];
            $catId = $data['ticket_category_id'];

            $overlap = PricingWindow::where('event_id', $event)
                ->where('ticket_category_id', $catId)
                ->where('is_active', true)
                ->whereNull('deleted_at')
                // Strict overlap (PRD 281): touching windows (end == start) do not overlap.
                ->where('start_date_time', '<', $endDate)
                ->where('end_date_time', '>', $startDate)
                ->exists();

            if ($overlap) {
                return response()->json([
                    'message' => 'An active pricing window already exists for this ticket category with overlapping dates.',
                    'errors' => ['start_date_time' => ['An active pricing window already exists for this ticket category with overlapping dates.']],
                ], 409);
            }
        }

        $window = PricingWindow::createWithinCap($data);
        if ($window === null) {
            return response()->json([
                'message' => 'This event has reached the maximum number of pricing windows.',
                'errors' => ['event_id' => ['Pricing window limit reached for this event or ticket tier.']],
            ], 422);
        }

        return response()->json([
            'message' => 'Pricing window created successfully.',
            'data' => new PricingWindowResource($window->load(['event', 'ticketTier'])),
        ], 201);
    }

    /**
     * Show a single pricing window.
     */
    public function show($event, $pricingWindow): PricingWindowResource
    {
        // Ownership first (no existence probing), then scope the window
        // to the URL event: a window from another event is a 404 here,
        // even for an admin or the owner of both events.
        $this->authorizeEventAccess(request(), $event);
        $window = PricingWindow::withTrashed()->findOrFail($pricingWindow);
        abort_unless((string) $window->event_id === (string) $event, 404);

        return new PricingWindowResource($window->load(['event', 'ticketTier']));
    }

    /**
     * Update a pricing window.
     */
    public function update(UpdatePricingWindowRequest $request, $event, $pricingWindow): JsonResponse
    {
        $this->authorizeEventOwner($request, $event);
        $window = PricingWindow::withTrashed()->findOrFail($pricingWindow);
        abort_unless((string) $window->event_id === (string) $event, 404);

        $validated = $request->validated();

        // Merged-window date invariants for partial PATCHes: the resulting
        // start must precede the resulting end, and the end must not pass
        // the event end (PRD step 141).
        $mergedStart = $validated['start_date_time'] ?? $window->start_date_time;
        $mergedEnd = $validated['end_date_time'] ?? $window->end_date_time;
        if (\Carbon\Carbon::parse($mergedEnd)->lte(\Carbon\Carbon::parse($mergedStart))) {
            return response()->json([
                'message' => 'The window end date must be after the start date.',
                'errors' => ['end_date_time' => ['The window end date must be after the start date.']],
            ], 422);
        }
        if ($error = $this->windowEndExceedsEvent($event, $mergedEnd)) {
            return $error;
        }

        if (array_key_exists('quantity_limit', $validated) && $validated['quantity_limit'] < $window->quantity_sold) {
            return response()->json([
                'message' => "Cannot reduce quantity limit below {$window->quantity_sold} tickets already sold.",
                'errors' => ['quantity_limit' => ["Cannot reduce quantity limit below {$window->quantity_sold} tickets already sold."]],
            ], 422);
        }

        $hasDateChange = $request->has('start_date_time') || $request->has('end_date_time');
        if ($hasDateChange && $window->quantity_sold > 0) {
            return response()->json([
                'message' => 'Cannot change dates on a pricing window that has sold tickets.',
                'errors' => ['start_date_time' => ['Cannot change dates on a pricing window that has sold tickets.']],
            ], 422);
        }

        $hasDateOrCategoryChange = $request->has('start_date_time')
            || $request->has('end_date_time')
            || $request->has('ticket_category_id');

        $hasActivationChange = $request->has('is_active')
            && $request->boolean('is_active')
            && !$window->is_active;

        if ($hasDateOrCategoryChange || $hasActivationChange) {
            $startDate = $validated['start_date_time'] ?? $window->start_date_time;
            $endDate = $validated['end_date_time'] ?? $window->end_date_time;
            $catId = $validated['ticket_category_id'] ?? $window->ticket_category_id;

            $willBeActive = $request->has('is_active') ? $request->boolean('is_active') : $window->is_active;

            if ($willBeActive && $startDate && $endDate) {
                $overlap = PricingWindow::where('event_id', $event)
                    ->where('ticket_category_id', $catId)
                    ->where('is_active', true)
                    ->whereNull('deleted_at')
                    ->where('id', '!=', $window->id)
                    // Strict overlap (PRD 281): touching windows (end == start) do not overlap.
                    ->where('start_date_time', '<', $endDate)
                    ->where('end_date_time', '>', $startDate)
                    ->exists();

                if ($overlap) {
                    return response()->json([
                        'message' => 'An active pricing window already exists for this ticket category with overlapping dates.',
                        'errors' => ['start_date_time' => ['An active pricing window already exists for this ticket category with overlapping dates.']],
                    ], 409);
                }
            }
        }

        $oldValues = $window->toArray();

        // Audit #60: moving a live window to another tier must not
        // push that tier past its cap; the move is one conditional
        // UPDATE (target-tier count excluding self), not a
        // count-then-update race. Trashed windows re-enter via
        // restoreWithinCap() instead.
        $movesTier = array_key_exists('ticket_category_id', $validated)
            && (string) ($validated['ticket_category_id'] ?? '') !== (string) ($window->ticket_category_id ?? '')
            && ! $window->trashed();
        if ($movesTier) {
            $clone = clone $window;
            $clone->fill($validated);
            $attrs = $clone->getDirty();
            $attrs['updated_at'] = now();
            $targetTier = $validated['ticket_category_id'];
            $query = \Illuminate\Support\Facades\DB::table('pricing_windows')
                ->where('id', $window->id)
                ->whereNull('deleted_at');
            if ($window->ticket_category_id === null) {
                $query->whereNull('ticket_category_id');
            } else {
                $query->where('ticket_category_id', $window->ticket_category_id);
            }
            if ($targetTier === null) {
                $query->whereRaw(
                    '(SELECT COUNT(*) FROM (SELECT 1 FROM pricing_windows '
                    .'WHERE event_id = ? AND ticket_category_id IS NULL '
                    .'AND deleted_at IS NULL AND id != ?) pw_tier) < ?',
                    [$event, $window->id, PricingWindow::MAX_PER_TIER]
                );
            } else {
                $query->whereRaw(
                    '(SELECT COUNT(*) FROM (SELECT 1 FROM pricing_windows '
                    .'WHERE event_id = ? AND ticket_category_id = ? '
                    .'AND deleted_at IS NULL AND id != ?) pw_tier) < ?',
                    [$event, $targetTier, $window->id, PricingWindow::MAX_PER_TIER]
                );
            }
            if ($query->update($attrs) !== 1) {
                $atCap = PricingWindow::where('event_id', $event)
                    ->where('ticket_category_id', $targetTier)
                    ->whereKeyNot($window->id)
                    ->count() >= PricingWindow::MAX_PER_TIER;

                return response()->json([
                    'message' => $atCap
                        ? 'This event has reached the maximum number of pricing windows.'
                        : 'The pricing window changed concurrently; retry the update.',
                    'errors' => ['ticket_category_id' => [$atCap
                        ? 'Pricing window limit reached for this ticket tier.'
                        : 'Concurrent modification.']],
                ], $atCap ? 422 : 409);
            }
            $window->refresh();
        } else {
            $window->update($validated);
        }

        return response()->json([
            'message' => 'Pricing window updated successfully.',
            'data' => new PricingWindowResource($window->fresh()->load(['event', 'ticketTier'])),
        ]);
    }

    /**
     * Soft-delete a pricing window.
     */
    public function destroy($event, $pricingWindow): JsonResponse
    {
        $this->authorizeEventOwner(request(), $event);
        $window = PricingWindow::withTrashed()->findOrFail($pricingWindow);
        abort_unless((string) $window->event_id === (string) $event, 404);

        if ($window->quantity_sold > 0) {
            return response()->json([
                'message' => 'Cannot delete a pricing window that has sold tickets. Restore it instead.',
                'errors' => ['window' => ['This window has sold tickets and cannot be deleted.']],
            ], 409);
        }

        $window->delete();

        return response()->json([
            'message' => 'Pricing window deleted successfully.',
        ]);
    }

    /**
     * Restore a soft-deleted pricing window.
     */
    public function restore($event, $pricingWindow): JsonResponse
    {
        $this->authorizeEventOwner(request(), $event);
        $window = PricingWindow::withTrashed()->findOrFail($pricingWindow);
        abort_unless((string) $window->event_id === (string) $event, 404);

        // Overlap check on restore: only enforce for active windows.
        // An inactive window cannot create a functional overlap, so restoring
        // an inactive window should succeed even if its date range overlaps.
        if ($window->is_active) {
            $overlap = PricingWindow::where('event_id', $event)
                ->where('ticket_category_id', $window->ticket_category_id)
                ->where('is_active', true)
                ->whereNull('deleted_at')
                ->where('id', '!=', $window->id)
                ->where('start_date_time', '<', $window->end_date_time)
                ->where('end_date_time', '>', $window->start_date_time)
                ->exists();

            if ($overlap) {
                return response()->json([
                    'message' => 'An active pricing window already exists for this ticket category with overlapping dates.',
                    'errors' => ['start_date_time' => ['Cannot restore: overlaps with an active pricing window.']],
                ], 409);
            }
        }

        // Audit #60: restore re-enters the capped set, so it goes
        // through the same atomic cap as creation.
        if (! $window->restoreWithinCap()) {
            return response()->json([
                'message' => 'This event has reached the maximum number of pricing windows.',
                'errors' => ['event_id' => ['Pricing window limit reached for this event or ticket tier.']],
            ], 422);
        }

        return response()->json([
            'message' => 'Pricing window restored successfully.',
            'data' => new PricingWindowResource($window->load(['event', 'ticketTier'])),
        ]);
    }

    /**
     * GET /api/organizer/events/{event}/pricing/preview — Preview pricing grouped by category.
     *
     * By default, soft-deleted windows are excluded. Pass ?include_deleted=1
     * to include them (admin/super-admin only).
     */
    public function preview(Request $request, $event): JsonResponse
    {
        $this->authorizeEventAccess($request, $event);

        // Cap the number of windows returned in a single response. Preview
        // groups in PHP after loading, so an unbounded ->get() on a
        // pathological event (thousands of windows) would build one giant
        // JSON payload. The cap keeps the response bounded; organizers with
        // more windows than the cap should use the paginated index endpoint.
        // Caller may ask for fewer, never more than the cap (and never a
        // negative limit, which some engines treat as unlimited).
        $maxWindows = min(self::PREVIEW_MAX_WINDOWS, max(1, (int) ($request->integer('max_windows') ?: self::PREVIEW_MAX_WINDOWS)));

        $query = PricingWindow::forEvent($event)
            ->with(['ticketTier'])
            ->prioritized();

        // Exclude soft-deleted windows by default; allow admins to include them.
        $includeDeleted = $request->boolean('include_deleted');
        if (!$includeDeleted) {
            $query->whereNull('deleted_at');
        } elseif (!$request->user()->hasRole('admin') && !$request->user()->hasRole('super-admin')) {
            return response()->json(['message' => 'Only admins can include deleted windows.'], 403);
        }

        $totalWindows = (clone $query)->toBase()->count();
        $windows = $query->limit($maxWindows)->get();

        // Group by ticket category, annotated with the effective price a
        // buyer would pay right now (window > early-bird > base) from the
        // same resolver checkout charges with — preview cannot drift.
        $pricing = app(\App\Features\Pricing\Services\EffectivePricingService::class);
        $grouped = $windows->groupBy('ticket_category_id')->map(function ($group) use ($pricing) {
            $tier = $group->first()->ticketTier;
            $quote = $tier ? $pricing->resolve($tier, 1) : null;

            return [
                'id' => (string) $group->first()->ticket_category_id,
                'ticket_category_id' => (string) $group->first()->ticket_category_id,
                'name' => optional($tier)->name,
                'ticket_category_name' => optional($tier)->name,
                'base_price' => $tier ? (float) $tier->price : null,
                'early_bird_price' => $tier?->early_bird_price !== null ? (float) $tier->early_bird_price : null,
                'effective_price' => $quote['price'] ?? null,
                'price_source' => $quote['source'] ?? null,
                'pricing_window_id' => $quote['window']?->id,
                'windows' => PricingWindowResource::collection($group),
            ];
        })->values();

        return response()->json([
            'event_id' => (string) $event,
            'total_windows' => $totalWindows,
            'returned_windows' => $windows->count(),
            'max_windows' => $maxWindows,
            'truncated' => $totalWindows > $windows->count(),
            'categories' => $grouped,
        ]);
    }
}


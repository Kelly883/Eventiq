<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Enums\EventStatus;
use App\Features\Analytics\Services\SalesAnalyticsService;
use App\Features\admin\Resources\AdminEventResource;
use App\Features\admin\Support\AdminPagination;
use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use App\Models\Event;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class AdminEventController extends Controller
{
    public function __construct(private AuditLogService $auditLogService)
    {
    }

    /**
     * GET /api/admin/events — moderation list with aggregates.
     * Previously returned raw models with nested organizer (leaking
     * payout subaccount codes); now AdminEventResource only.
     */
    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'status' => ['nullable', 'string', 'max:50'],
            'search' => ['nullable', 'string', 'max:255'],
            'category' => ['nullable', 'string', 'max:100'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'perPage' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $events = $this->moderationQuery()
            ->when($validated['status'] ?? null, fn ($q, $status) => $q->byStatus($status))
            ->when($validated['category'] ?? null, fn ($q, $category) => $q->byCategory($category))
            ->when($validated['search'] ?? null, fn ($q, $search) => $q->search($search))
            ->orderByDesc('events.created_at')
            ->paginate(AdminPagination::perPage($validated['perPage'] ?? $validated['per_page'] ?? null));

        $this->attachRevenueByCurrency($events->getCollection()->all());

        return AdminPagination::response(
            $events,
            fn (Event $event) => (new AdminEventResource($event))->toArray($request)
        );
    }

    /** GET /api/admin/events/{id} */
    public function show(Request $request, int $id): JsonResponse
    {
        $event = $this->moderationQuery()->findOrFail($id);
        $this->attachRevenueByCurrency([$event]);

        return response()->json(['data' => (new AdminEventResource($event))->toArray($request)]);
    }

    /** POST /api/admin/events/{id}/flag — AdminEventFlagRequest */
    public function flag(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['required', 'string', 'max:1000']]);
        $event = Event::findOrFail($id);

        if ($event->status === EventStatus::Cancelled->value) {
            return response()->json(['message' => 'A cancelled event cannot be flagged.'], 422);
        }

        $event->forceFill([
            'status' => EventStatus::Flagged->value,
            'flag_reason' => $validated['reason'],
            'flag_date' => now(),
            'moderated_by' => $request->user()->id,
            'moderated_at' => now(),
            'moderation_reason' => $validated['reason'],
        ])->save();

        $this->auditLogService->log('event_flagged', 'event', $event->id, [
            'reason' => $validated['reason'],
        ], $request->user()->id);

        return $this->show($request, $id);
    }

    /** POST /api/admin/events/{id}/unflag */
    public function unflag(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['nullable', 'string', 'max:1000']]);
        $event = Event::findOrFail($id);

        if ($event->status !== EventStatus::Flagged->value) {
            return response()->json(['message' => 'Only flagged events can be unflagged.'], 422);
        }

        $event->forceFill([
            'status' => EventStatus::Published->value,
            'flag_reason' => null,
            'flag_date' => null,
            'moderated_by' => $request->user()->id,
            'moderated_at' => now(),
            'moderation_reason' => $validated['reason'] ?? null,
        ])->save();

        $this->auditLogService->log('event_unflagged', 'event', $event->id, [
            'reason' => $validated['reason'] ?? null,
        ], $request->user()->id);

        return $this->show($request, $id);
    }

    /** POST /api/admin/events/{id}/cancel — AdminEventCancelRequest */
    public function cancel(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['required', 'string', 'max:1000']]);
        $event = Event::findOrFail($id);

        if ($event->status === EventStatus::Cancelled->value) {
            return response()->json(['message' => 'Event is already cancelled.'], 422);
        }

        $event->forceFill([
            'status' => EventStatus::Cancelled->value,
            'moderated_by' => $request->user()->id,
            'moderated_at' => now(),
            'moderation_reason' => $validated['reason'],
        ])->save();

        $this->auditLogService->log('event_cancelled', 'event', $event->id, [
            'reason' => $validated['reason'],
        ], $request->user()->id);

        return $this->show($request, $id);
    }

    /**
     * Orders-based, currency-separated gross/refunds/net per event.
     * The legacy scalar `revenue` (successful payments summed across
     * currencies) is kept for existing clients.
     *
     * @param  Event[]  $events
     */
    private function attachRevenueByCurrency(array $events): void
    {
        if ($events === []) {
            return;
        }
        $analytics = app(SalesAnalyticsService::class);
        $aggregate = $analytics->aggregate(
            array_map(fn (Event $e) => (int) $e->id, $events),
            $analytics->allTimeRange()
        );
        foreach ($events as $event) {
            $event->setAttribute('revenue_by_currency', $analytics->totalsFor($aggregate, (int) $event->id));
        }
    }

    /**
     * Aggregates in one query (no N+1): tickets sold / distinct attendees
     * from tickets, revenue from successful payments joined via orders
     * (payments.event_id is a legacy uuid column that never matches the
     * bigint events.id, so orders is the reliable path).
     */
    private function moderationQuery()
    {
        $tickets = DB::table('tickets')
            ->selectRaw('event_id, COUNT(*) as tickets_sold, COUNT(DISTINCT attendee_email) as attendee_count')
            ->whereNotIn('status', ['void', 'purged', 'cancelled'])
            ->groupBy('event_id');

        $revenue = DB::table('payments')
            ->join('orders', 'orders.id', '=', 'payments.order_id')
            ->selectRaw('orders.event_id as event_id, COALESCE(SUM(payments.amount), 0) as revenue')
            ->where('payments.status', 'success')
            ->groupBy('orders.event_id');

        return Event::query()
            ->without('organizer')
            ->with(['organizer:id,displayName,business_name'])
            ->leftJoinSub($tickets, 'ticket_agg', 'ticket_agg.event_id', '=', 'events.id')
            ->leftJoinSub($revenue, 'revenue_agg', 'revenue_agg.event_id', '=', 'events.id')
            ->select('events.*')
            ->selectRaw('COALESCE(ticket_agg.tickets_sold, 0) as tickets_sold')
            ->selectRaw('COALESCE(ticket_agg.attendee_count, 0) as attendee_count')
            ->selectRaw('COALESCE(revenue_agg.revenue, 0) as revenue');
    }
}

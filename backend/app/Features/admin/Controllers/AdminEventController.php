<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Enums\EventStatus;
use App\Features\Analytics\Services\SalesAnalyticsService;
use App\Features\admin\Resources\AdminEventResource;
use App\Features\admin\Support\AdminApprovalService;
use App\Features\admin\Support\AdminPagination;
use App\Features\admin\Support\EventCancellationService;
use App\Features\Notifications\Services\InboxNotificationService;
use App\Models\AdminApprovalRequest;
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

    /**
     * POST /api/admin/events/{id}/flag — moderation hold.
     * Flagged events are not published, so checkout/cart validation
     * refuses new sales while flagged. The prior status is stored
     * so unflag restores exactly it (a flagged draft must not come
     * back published).
     */
    public function flag(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['required', 'string', 'max:1000']]);
        $event = Event::findOrFail($id);

        if ($event->status === EventStatus::Cancelled->value) {
            return response()->json(['message' => 'A cancelled event cannot be flagged.'], 422);
        }
        if ($event->status === EventStatus::Flagged->value) {
            return response()->json(['message' => 'Event is already flagged.'], 422);
        }

        $fill = [
            'status' => EventStatus::Flagged->value,
            'flag_reason' => $validated['reason'],
            'flag_date' => now(),
            'moderated_by' => $request->user()->id,
            'moderated_at' => now(),
            'moderation_reason' => $validated['reason'],
        ];
        // status_before_flag is migration-guaranteed; no Schema
        // probe in the submit path (pooler 25P02 shape). Conditional
        // claim: a concurrent moderation decision wins, this 409s
        // instead of overwriting status_before_flag.
        $fill['status_before_flag'] = $event->status;
        $claimed = Event::whereKey($event->id)->where('status', $event->status)->update($fill);
        if ($claimed !== 1) {
            return response()->json(['message' => 'Event status changed concurrently; reload and retry.'], 409);
        }
        $event->forceFill($fill);

        $this->auditLogService->log('event_flagged', 'event', $event->id, [
            'reason' => $validated['reason'],
            'prior_status' => $fill['status_before_flag'] ?? null,
        ], $request->user()->id);
        $this->notifyOrganizer($event, 'event_flagged', 'Your event was flagged: '.$event->title,
            'Sales are on hold while an administrator reviews this event. Reason: '.$validated['reason']);

        return $this->show($request, $id);
    }

    /** POST /api/admin/events/{id}/unflag — restores the pre-flag status. */
    public function unflag(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['nullable', 'string', 'max:1000']]);
        $event = Event::findOrFail($id);

        // Self-dealing: unflagging your own event restores it to
        // published — the same decision as approve.
        $ownerId = $event->organizer?->user_id ?? $event->organizer?->userId ?? $event->user_id ?? null;
        if ($ownerId !== null && (string) $ownerId === (string) $request->user()->id) {
            return response()->json([
                'message' => 'You cannot unflag your own event — a second admin must review it.',
            ], 403);
        }

        if ($event->status !== EventStatus::Flagged->value) {
            return response()->json(['message' => 'Only flagged events can be unflagged.'], 422);
        }

        // Fail safe: unknown prior status restores to draft, never
        // straight to published.
        $prior = $event->status_before_flag;
        $restored = in_array($prior, [EventStatus::Published->value, EventStatus::Draft->value], true)
            ? $prior
            : EventStatus::Draft->value;

        $fill = [
            'status' => $restored,
            'flag_reason' => null,
            'flag_date' => null,
            'moderated_by' => $request->user()->id,
            'moderated_at' => now(),
            'moderation_reason' => $validated['reason'] ?? null,
        ];
        $fill['status_before_flag'] = null;
        $claimed = Event::whereKey($event->id)->where('status', EventStatus::Flagged->value)->update($fill);
        if ($claimed !== 1) {
            return response()->json(['message' => 'Event status changed concurrently; reload and retry.'], 409);
        }
        $event->forceFill($fill);

        $this->auditLogService->log('event_unflagged', 'event', $event->id, [
            'reason' => $validated['reason'] ?? null,
            'restored_status' => $restored,
        ], $request->user()->id);
        $this->notifyOrganizer($event, 'event_unflagged', 'Your event was cleared: '.$event->title,
            'The moderation hold was lifted; the event is back to '.$restored.'.');

        return $this->show($request, $id);
    }

    /**
     * POST /api/admin/events/{id}/approve — publish a draft/flagged
     * event, or approve a Tier 0 organizer's first publish held in
     * pending_review (which also marks the organizer's first publish
     * approved, so later events publish freely while unverified).
     */
    public function approve(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['nullable', 'string', 'max:1000']]);
        $event = Event::findOrFail($id);

        // Self-dealing: an admin-organizer must not approve (and
        // thereby publish / first-publish-unlock) their own event.
        // Bulk approve runs this same path per item.
        $ownerId = $event->organizer?->user_id ?? $event->organizer?->userId ?? $event->user_id ?? null;
        if ($ownerId !== null && (string) $ownerId === (string) $request->user()->id) {
            return response()->json([
                'message' => 'You cannot approve your own event — a second admin must review it.',
            ], 403);
        }

        if (! in_array($event->status, [EventStatus::Draft->value, EventStatus::Flagged->value, EventStatus::PendingReview->value], true)) {
            return response()->json(['message' => 'Only draft, flagged or pending-review events can be approved.'], 422);
        }
        $wasPendingReview = $event->status === EventStatus::PendingReview->value;

        $fill = [
            'status' => EventStatus::Published->value,
            'flag_reason' => null,
            'flag_date' => null,
            'moderated_by' => $request->user()->id,
            'moderated_at' => now(),
            'moderation_reason' => $validated['reason'] ?? null,
        ];
        $fill['status_before_flag'] = null;
        $claimed = Event::whereKey($event->id)->where('status', $event->status)->update($fill);
        if ($claimed !== 1) {
            return response()->json(['message' => 'Event status changed concurrently; reload and retry.'], 409);
        }
        $event->forceFill($fill);

        if ($wasPendingReview && $event->organizer
            && $event->organizer->first_publish_approved_at === null) {
            $event->organizer->forceFill(['first_publish_approved_at' => now()])->save();
        }

        $this->auditLogService->log('event_approved', 'event', $event->id, [
            'reason' => $validated['reason'] ?? null,
            'was_pending_review' => $wasPendingReview,
        ], $request->user()->id);
        $this->notifyOrganizer($event, 'event_approved', 'Your event was approved: '.$event->title,
            'An administrator approved and published this event.');

        return $this->show($request, $id);
    }

    /**
     * POST /api/admin/events/{id}/reject-review — send a Tier 0 first
     * publish held in pending_review back to draft with a reason the
     * organizer can act on. The organizer may edit and resubmit
     * (publishing again returns it to pending_review).
     */
    public function rejectReview(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['required', 'string', 'max:1000']]);
        $event = Event::findOrFail($id);

        if ($event->status !== EventStatus::PendingReview->value) {
            return response()->json(['message' => 'Only pending-review events can be rejected back to draft.'], 422);
        }

        $claimed = Event::whereKey($event->id)
            ->where('status', EventStatus::PendingReview->value)
            ->update([
                'status' => EventStatus::Draft->value,
                'moderated_by' => $request->user()->id,
                'moderated_at' => now(),
                'moderation_reason' => $validated['reason'],
            ]);
        if ($claimed !== 1) {
            return response()->json(['message' => 'Event status changed concurrently; reload and retry.'], 409);
        }

        $this->auditLogService->log('event_review_rejected', 'event', $event->id, [
            'reason' => $validated['reason'],
        ], $request->user()->id);
        $this->notifyOrganizer($event, 'event_review_rejected', 'Your event needs changes: '.$event->title,
            'An administrator reviewed your first event and returned it to draft: '.$validated['reason']);

        return $this->show($request, $id);
    }

    /**
     * POST /api/admin/events/{id}/cancel — AdminEventCancelRequest.
     * With paid sales this moves money (void + auto-refund), so it
     * is maker-checker: 202 pending a second admin. Without sales
     * it executes immediately. Either way tickets are voided,
     * refunds queued, and attendees/organizer notified.
     */
    public function cancel(Request $request, int $id): JsonResponse
    {
        $validated = $request->validate(['reason' => ['required', 'string', 'max:1000']]);
        $event = Event::findOrFail($id);

        if ($event->status === EventStatus::Cancelled->value) {
            return response()->json(['message' => 'Event is already cancelled.'], 422);
        }

        $cancellation = app(EventCancellationService::class);
        $requestApproval = function () use ($request, $event, $validated) {
            $approval = app(AdminApprovalService::class)->request(
                AdminApprovalRequest::TYPE_EVENT_CANCEL,
                $request->user(),
                'event',
                (string) $event->id,
                ['reason' => $validated['reason']],
                $validated['reason'],
            );

            return response()->json([
                'message' => 'Cancelling an event with paid sales requires second admin approval',
                'requires_second_approval' => true,
                'approval' => $approval->toPublicArray(),
            ], 202);
        };
        if ($cancellation->hasPaidSales($event)) {
            return $requestApproval();
        }

        try {
            $result = $cancellation->cancel($event, $validated['reason'], $request->user());
        } catch (\App\Features\admin\Support\EventCancellationRequiresApprovalException) {
            // Audit #102: a paid sale landed between the unlocked
            // check above and the service's locked re-check — route
            // to maker-checker instead of executing.
            return $requestApproval();
        }

        $response = $this->show($request, $id);
        $payload = $response->getData(true);
        $payload['cancellation'] = $result;

        return response()->json($payload);
    }

    private function notifyOrganizer(Event $event, string $type, string $title, string $body): void
    {
        $organizerUserId = $event->organizer?->user_id ?? $event->user_id;
        if ($organizerUserId) {
            app(InboxNotificationService::class)->notify(
                (string) $organizerUserId,
                $type,
                $title,
                $body,
                ['event_id' => (string) $event->id],
                $type.':'.$event->id.':'.now()->timestamp,
            );
        }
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
    /**
     * POST /api/admin/events/bulk {action: approve|flag|cancel, ids[], reason?}
     * PRD 211. Each id runs the exact single-event path — including
     * maker-checker for cancelling events with paid sales, reported
     * per item as pending_approval (202) instead of cancelled.
     */
    public function bulk(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'action' => ['required', 'string', 'in:approve,flag,cancel'],
            'ids' => ['required', 'array', 'min:1', 'max:100'],
            'ids.*' => ['integer', 'min:1'],
            'reason' => ['nullable', 'string', 'max:1000'],
        ]);
        if (in_array($validated['action'], ['flag', 'cancel'], true)
            && empty(trim((string) ($validated['reason'] ?? '')))) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'reason' => ['A reason is required to ' . $validated['action'] . ' events.'],
            ]);
        }

        $results = [];
        foreach (array_unique($validated['ids']) as $id) {
            $sub = Request::create('/', 'POST', ['reason' => $validated['reason'] ?? null]);
            $sub->setUserResolver(fn () => $request->user());
            try {
                $response = match ($validated['action']) {
                    'approve' => $this->approve($sub, (int) $id),
                    'flag' => $this->flag($sub, (int) $id),
                    'cancel' => $this->cancel($sub, (int) $id),
                };
                $payload = $response->getData(true);
                $pending = $response->getStatusCode() === 202;
                $results[] = [
                    'id' => (int) $id,
                    'ok' => $response->getStatusCode() < 300,
                    'pending_approval' => $pending,
                    'status' => $response->getStatusCode(),
                    'message' => $pending
                        ? 'Requires second admin approval.'
                        : ($payload['message'] ?? null),
                ];
            } catch (\Illuminate\Database\Eloquent\ModelNotFoundException) {
                $results[] = ['id' => (int) $id, 'ok' => false, 'pending_approval' => false,
                    'status' => 404, 'message' => 'Event not found.'];
            } catch (\Illuminate\Validation\ValidationException $e) {
                $results[] = ['id' => (int) $id, 'ok' => false, 'pending_approval' => false,
                    'status' => 422, 'message' => collect($e->errors())->flatten()->first()];
            }
        }

        $succeeded = collect($results)->where('ok', true)->count();
        $this->auditLogService->log('event_bulk_' . $validated['action'], 'event', $request->user()->id, [
            'ids' => array_column($results, 'id'),
            'succeeded' => $succeeded,
            'failed' => count($results) - $succeeded,
            'reason' => $validated['reason'] ?? null,
        ], $request->user()->id);

        return response()->json([
            'data' => [
                'action' => $validated['action'],
                'succeeded' => $succeeded,
                'failed' => count($results) - $succeeded,
                'results' => $results,
            ],
        ]);
    }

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
            ->with(['organizer:id,displayName'])
            ->leftJoinSub($tickets, 'ticket_agg', 'ticket_agg.event_id', '=', 'events.id')
            ->leftJoinSub($revenue, 'revenue_agg', 'revenue_agg.event_id', '=', 'events.id')
            ->select('events.*')
            ->selectRaw('COALESCE(ticket_agg.tickets_sold, 0) as tickets_sold')
            ->selectRaw('COALESCE(ticket_agg.attendee_count, 0) as attendee_count')
            ->selectRaw('COALESCE(revenue_agg.revenue, 0) as revenue');
    }
}

<?php

namespace App\Features\CheckIn\Controllers;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use App\Features\Checkout\Models\Ticket as CheckInTicket;
use App\Features\CheckIn\Models\AuditLog;
use App\Features\CheckIn\Models\FraudEvent;
use App\Features\CheckIn\Http\Resources\TicketResource;
use App\Features\CheckIn\Http\Resources\AuditLogResource;
use App\Features\CheckIn\Http\Resources\FraudEventResource;
use App\Features\CheckIn\Policies\CheckInPolicy;
use App\Support\CsvCell;

class CheckInController extends Controller
{
    public function __construct(private readonly CheckInPolicy $checkInPolicy)
    {
    }

    private function authorizeVenueStaff($user): void
    {
        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can perform this action.');
        }
    }

    /**
     * Scope a ticket query to events owned by the authenticated organizer
     * (admins see everything).
     */
    private function scopeToAccessibleEvents($query, $user)
    {
        return $this->checkInPolicy->scopeToAccessibleEvents($query, $user);
    }

    /**
     * Determine whether the user may act on the given ticket's event.
     */
    private function canAccessTicket($user, $ticket): bool
    {
        return $this->checkInPolicy->scopeToAccessibleEvents(
            CheckInTicket::where('id', $ticket->id),
            $user
        )->exists();
    }

    /**
     * List tickets for a given event with optional filters.
     *
     * GET /api/venue/check-ins
     */
    public function index(Request $request)
    {
        $this->authorizeVenueStaff($request->user());

        $validated = $request->validate([
            'event_id' => ['nullable', 'integer', 'min:1'],
            'status' => ['nullable', 'string', 'max:50'],
            'search' => ['nullable', 'string', 'max:100'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
        ]);
        $eventId = $validated['event_id'] ?? null;
        $status = $validated['status'] ?? null;
        $search = $validated['search'] ?? null;

        $query = CheckInTicket::query()->with(['event', 'user', 'fraudEvents', 'ticketTier', 'order.fraudEvents']);
        $query = $this->scopeToAccessibleEvents($query, $request->user());

        if ($eventId) {
            $query->byEvent($eventId);
        }

        if ($status) {
            $query->where('status', $status);
        }

        if ($search) {
            $like = \App\Support\LikeSearch::pattern(strtolower($search));
            $query->where(function ($q) use ($like) {
                $q->whereRaw("LOWER(ticket_id) LIKE ? ESCAPE '!'", [$like])
                  ->orWhereRaw("LOWER(attendee_name) LIKE ? ESCAPE '!'", [$like])
                  ->orWhereRaw("LOWER(attendee_email) LIKE ? ESCAPE '!'", [$like]);
            });
        }

        $perPage = min(max((int) $request->query('per_page', 50), 1), 100);
        $tickets = $query->orderBy('created_at', 'desc')->paginate($perPage);

        return response()->json([
            'data' => TicketResource::collection($tickets->items()),
            'meta' => [
                'current_page' => $tickets->currentPage(),
                'last_page' => $tickets->lastPage(),
                'per_page' => $tickets->perPage(),
                'total' => $tickets->total(),
            ],
        ]);
    }

    /**
     * Show a specific ticket with its fraud events and audit logs.
     *
     * GET /api/venue/check-ins/{ticket}
     */
    public function show(Request $request, string $ticket)
    {
        $this->authorizeVenueStaff($request->user());

        // Resolve manually: route-model binding would compare a
        // non-UUID segment against the uuid PK (PG 500, not 404).
        $ticket = CheckInTicket::resolveByCode($ticket);
        if (!$ticket) {
            abort(404, 'Ticket not found.');
        }

        if (!$this->canAccessTicket($request->user(), $ticket)) {
            abort(403, 'You are not authorized to view this ticket.');
        }

        $ticket->loadMissing(['event', 'user', 'fraudEvents']);

        return new TicketResource($ticket);
    }

    /**
     * Check in a ticket by QR code or ticket ID.
     *
     * POST /api/venue/check-in
     */
    public function store(Request $request)
    {
        $this->authorizeVenueStaff($request->user());

        $validated = $request->validate([
            'ticket_code' => ['required', 'string', 'max:8192'],
            'event_id' => ['required', 'integer', 'min:1'],
            'scanned_at' => ['nullable', 'date'],
            'client_mutation_id' => ['nullable', 'string', 'max:64'],
        ]);

        $ticketCode = $validated['ticket_code'];
        $eventId = $validated['event_id'];
        $scannedAt = $validated['scanned_at'] ?? now()->toIso8601String();
        $clientMutationId = $validated['client_mutation_id'] ?? null;

        // Shared check-in service: case-insensitive manual codes,
        // fraud hold, selected-event match, ended, conditional
        // duplicate guard, check_ins + audit rows.
        $service = app(\App\Features\CheckIn\Services\CheckInService::class);
        $resolved = $service->resolveTicket($ticketCode);
        if (!$resolved) {
            return response()->json([
                'success' => false,
                'message' => 'Ticket not found or invalid.',
            ], 404);
        }

        // Idempotency scoped to (actor, event, ticket) — see
        // Venue\\CheckInController. Another actor's mutation id
        // must never produce a false success or leak a ticket id.
        if ($clientMutationId) {
            $existingCheckIn = AuditLog::where('action', 'check_in')
                ->where('user_id', $request->user()->id)
                ->where('metadata->client_mutation_id', $clientMutationId)
                ->first();

            if ($existingCheckIn) {
                $sameScope = (string) $existingCheckIn->target_id === (string) $resolved->id
                    && (string) ($existingCheckIn->metadata['event_id'] ?? $eventId) === (string) $eventId;
                if (! $sameScope) {
                    return response()->json([
                        'success' => false,
                        'message' => 'client_mutation_id was already used for a different check-in.',
                        'reason' => 'idempotency_conflict',
                    ], 409);
                }
                return response()->json([
                    'success' => true,
                    'message' => 'Check-in already processed (idempotent duplicate).',
                    'id' => $existingCheckIn->id,
                    'ticket_id' => $existingCheckIn->target_id,
                    'is_duplicate' => true,
                ]);
            }
        }

        $outcome = $service->checkIn($resolved, $request->user(), [
            'selected_event_id' => $eventId,
            'scanned_at' => $scannedAt,
            'client_mutation_id' => $clientMutationId,
            'method' => 'venue_check_in',
        ]);
        $ticket = $outcome['ticket'] ?? $resolved;

        if ($outcome['outcome'] !== 'checked_in') {
            $status = match ($outcome['outcome']) {
                'forbidden', 'fraud_held' => 403,
                'not_found' => 404,
                default => 422,
            };

            return response()->json([
                'success' => false,
                'message' => $outcome['reason'] ?? 'Ticket cannot be checked in.',
                'reason' => $outcome['outcome'] === 'duplicate' ? 'already_checked_in' : $outcome['outcome'],
                'is_duplicate' => $outcome['outcome'] === 'duplicate',
                'checked_in_at' => $ticket->checked_in_at,
            ], $status);
        }

        $ticket->loadMissing(['event', 'user', 'fraudEvents']);

        return response()->json([
            'success' => true,
            'message' => 'Check-in processed successfully.',
            'data' => new TicketResource($ticket),
        ]);
    }

    /**
     * Search tickets by query string.
     *
     * GET /api/venue/check-ins/search
     */
    public function search(Request $request)
    {
        $this->authorizeVenueStaff($request->user());

        $validated = $request->validate([
            'q' => ['required', 'string', 'min:1', 'max:100'],
            'event_id' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
        ]);

        $query = CheckInTicket::query()->with(['event', 'user', 'fraudEvents']);
        $query = $this->scopeToAccessibleEvents($query, $request->user());

        if ($validated['event_id'] ?? null) {
            $query->byEvent($validated['event_id']);
        }

        $search = $validated['q'];
        $like = \App\Support\LikeSearch::pattern(strtolower($search));
        $query->where(function ($q) use ($like) {
            $q->whereRaw("LOWER(ticket_id) LIKE ? ESCAPE '!'", [$like])
              ->orWhereRaw("LOWER(attendee_name) LIKE ? ESCAPE '!'", [$like])
              ->orWhereRaw("LOWER(attendee_email) LIKE ? ESCAPE '!'", [$like]);
        });

        $perPage = min((int) ($validated['per_page'] ?? 50), 100);
        $results = $query->orderBy('created_at', 'desc')->paginate($perPage);

        return response()->json([
            'results' => TicketResource::collection($results->items()),
            'total' => $results->total(),
            'query' => $search,
            'meta' => [
                'current_page' => $results->currentPage(),
                'last_page' => $results->lastPage(),
                'per_page' => $results->perPage(),
                'total' => $results->total(),
            ],
        ]);
    }

    /**

    /**
     * Real-time check-in statistics for an event.
     *
     * GET /api/venue/check-ins/stats
     */
    public function stats(Request $request)
    {
        $this->authorizeVenueStaff($request->user());
        $validated = $request->validate([
            'event_id' => ['nullable', 'integer', 'min:1'],
            // Step 233 delta polling: ISO timestamp of the client's
            // lastUpdateAt; unchanged scope answers changed=false
            // with no counts instead of a full stats payload.
            'since' => ['nullable', 'date'],
        ]);
        $eventId = $validated['event_id'] ?? null;
        $since = $validated['since'] ?? null;

        $query = CheckInTicket::query();
        $query = $this->scopeToAccessibleEvents($query, $request->user());

        if ($eventId) {
            $query->byEvent($eventId);
        }

        $lastUpdateAt = (clone $query)->max('updated_at');
        $lastUpdateIso = $lastUpdateAt
            ? \Carbon\Carbon::parse($lastUpdateAt)->toIso8601String() : null;
        if ($since !== null && $lastUpdateIso !== null
            && \Carbon\Carbon::parse($since)->greaterThanOrEqualTo(\Carbon\Carbon::parse($lastUpdateIso))) {
            return response()->json([
                'success' => true,
                'data' => ['changed' => false, 'lastUpdateAt' => $lastUpdateIso],
            ]);
        }

        $total = (clone $query)->count();
        // Any marker counts: status, flag, or timestamp (three writers).
        $checkedIn = (clone $query)->where(function ($q) {
            $q->where('status', 'checked_in')->orWhere('checked_in', true)->orWhereNotNull('checked_in_at');
        })->count();
        $void = (clone $query)->whereIn('status', ['void', 'voided', 'cancelled', 'refunded'])->count();
        // Capacity through the same accessible-event scope as the
        // counts: an unscoped lookup leaked capacity for events the
        // caller cannot access. Inaccessible/nonexistent => total.
        $capacity = $eventId
            ? (int) ($this->checkInPolicy->scopeEvents(\App\Models\Event::query(), $request->user())
                ->whereKey($eventId)->value('capacity') ?? $total)
            : $total;
        $remaining = max(0, $total - $checkedIn);
        $rate = $total > 0 ? round(($checkedIn / $total) * 100, 1) : 0;

        return response()->json([
            'success' => true,
            'data' => [
                'total' => $total,
                'totalCapacity' => $capacity,
                'checked_in' => $checkedIn,
                'totalCheckedIn' => $checkedIn,
                'remaining' => $remaining,
                'totalRemaining' => $remaining,
                'void' => $void,
                'totalVoid' => $void,
                'rate' => $rate,
                'changed' => true,
                'lastUpdateAt' => $lastUpdateIso ?? now()->toIso8601String(),
                // Real delta since the client's watermark (null on
                // first load): tickets checked in after `since`.
                'checkedInSince' => $since !== null
                    ? (clone $query)->where('checked_in_at', '>', \Carbon\Carbon::parse($since))->count()
                    : null,
            ],
        ]);
    }

    /**
     * Export check-in records as CSV or JSON.
     *
     * GET /api/venue/check-ins/export
     */
    public function export(Request $request)
    {
        $this->authorizeVenueStaff($request->user());

        $validated = $request->validate([
            'event_id' => ['nullable', 'integer', 'min:1'],
            'format' => ['nullable', 'string', 'in:csv,json'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:1000'],
            'page' => ['nullable', 'integer', 'min:1'],
        ]);
        $eventId = $validated['event_id'] ?? null;
        $format = $validated['format'] ?? 'csv';

        if (!in_array($format, ['csv', 'json'])) {
            return response()->json(['success' => false, 'message' => 'Invalid format. Use csv or json.'], 422);
        }

        $query = CheckInTicket::query()->with(['event', 'user']);
        $query = $this->scopeToAccessibleEvents($query, $request->user());

        if ($eventId) {
            $query->byEvent($eventId);
        }

        $perPage = min(max((int) $request->query('per_page', 100), 1), 1000);
        $page = max((int) $request->query('page', 1), 1);

        if ($format === 'json') {
            $tickets = $query->orderBy('created_at', 'desc')->paginate($perPage, ['*'], 'page', $page);

            return response()->json([
                'success' => true,
                'data' => TicketResource::collection($tickets->items()),
                'exported_at' => now()->toIso8601String(),
                'meta' => [
                    'current_page' => $tickets->currentPage(),
                    'last_page' => $tickets->lastPage(),
                    'per_page' => $tickets->perPage(),
                    'total' => $tickets->total(),
                ],
            ]);
        }

        // CSV is capped, never unbounded.
        $tickets = $query->orderBy('created_at', 'desc')->limit(5000)->get();

        // CSV export
        $headers = [
            'Content-Type' => 'text/csv',
            'Content-Disposition' => 'attachment; filename="check-in-export.csv"',
        ];

        $exporter = $request->user();
        $accessByEvent = [];
        $callback = function () use ($tickets, $exporter, &$accessByEvent) {
            $handle = fopen('php://output', 'w');
            fputcsv($handle, [
                'ticket_id', 'attendee_name', 'attendee_email',
                'event_name', 'status', 'checked_in_at',
                'checked_in_by', 'created_at',
            ]);
            foreach ($tickets as $ticket) {
                // CsvCell guards spreadsheet formula injection from
                // user-controlled attendee/event names.
                // Bulk export must not hand door staff (assigned-only
                // access) unmasked attendee emails: TicketResource
                // masks them, and the CSV must not bypass that.
                // Admins and the event's own organizer keep raw emails.
                // Cache per event: accessLevel() queries ownership /
                // assignment, and the CSV can hold 5000 rows.
                $access = $accessByEvent[$ticket->event_id] ??= ($ticket->event
                    ? $this->checkInPolicy->accessLevel($exporter, $ticket->event)
                    : null);
                $email = in_array($access, ['admin', 'own'], true)
                    ? ($ticket->attendee_email ?? '')
                    : (\App\Features\Delivery\Controllers\DeliveryController::maskRecipient($ticket->attendee_email) ?? '');
                fwrite($handle, CsvCell::line([
                    $ticket->ticket_id,
                    $ticket->attendee_name ?? '',
                    $email,
                    $ticket->event?->name ?? '',
                    $ticket->status,
                    $ticket->checked_in_at ?? '',
                    $ticket->checked_in_by ?? '',
                    $ticket->created_at?->toIso8601String() ?? '',
                ])."\n");
            }
            fclose($handle);
        };

        return response()->stream($callback, 200, $headers);
    }

    /**
     * Audit log of all check-in actions.
     *
     * GET /api/venue/check-ins/history
     */
    public function history(Request $request)
    {
        $this->authorizeVenueStaff($request->user());

        $validated = $request->validate([
            'event_id' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:200'],
            'page' => ['nullable', 'integer', 'min:1'],
        ]);
        $eventId = $validated['event_id'] ?? null;
        $perPage = min((int) ($validated['per_page'] ?? 50), 200);

        $query = AuditLog::query()
            ->with(['user:id,name'])
            ->where('action', '!=', 'fraud_suspected');

        // Venue staff only see audit rows for their events (event id
        // lives in metadata); admins see everything.
        $user = $request->user();
        if (! $user->hasRole('admin')) {
            // Own + assigned (admin handled above): the same union
            // scope as every other door surface.
            $accessibleEventIds = $this->checkInPolicy
                ->scopeEvents(\App\Models\Event::query(), $user)
                ->pluck('id')->map(fn ($id) => (string) $id)->all();
            $query->where(function ($q) use ($accessibleEventIds) {
                foreach ($accessibleEventIds as $accessibleId) {
                    $q->orWhere('metadata->event_id', $accessibleId);
                }
                if ($accessibleEventIds === []) {
                    $q->whereRaw('1 = 0');
                }
            });
        }

        if ($eventId) {
            $query->byEvent((string) $eventId);
        }

        $logs = $query->orderBy('created_at', 'desc')->paginate($perPage);

        return response()->json([
            'success' => true,
            'data' => collect($logs->items())->map(fn (AuditLog $log) => [
                'id' => $log->id,
                'action' => $log->action,
                'target_type' => $log->target_type,
                'target_id' => $log->target_id,
                'event_id' => $log->metadata['event_id'] ?? null,
                'ticket_id' => $log->metadata['ticket_id'] ?? $log->target_id,
                'attendee_name' => $log->metadata['attendee_name'] ?? null,
                'scanned_at' => $log->metadata['scanned_at'] ?? null,
                'user' => $log->user ? ['id' => $log->user->id, 'name' => $log->user->name] : null,
                'created_at' => $log->created_at?->toIso8601String(),
            ])->all(),
            'meta' => [
                'current_page' => $logs->currentPage(),
                'last_page' => $logs->lastPage(),
                'per_page' => $logs->perPage(),
                'total' => $logs->total(),
            ],
        ]);
    }
}

<?php

namespace App\Features\admin\Controllers;

use App\Features\admin\Support\AdminApprovalService;
use App\Features\admin\Support\AdminPagination;
use App\Features\Checkout\Models\Ticket;
use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use App\Models\AdminApprovalRequest;
use App\Support\LikeSearch;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class AdminTicketController extends Controller
{
    public function __construct(
        private AuditLogService $auditLogService
    ) {}

    public function index(Request $request): JsonResponse
    {
        $validated = $request->validate([
            'event_id' => ['nullable', 'integer', 'min:1'],
            'status' => ['nullable', 'string', 'max:50'],
            'search' => ['nullable', 'string', 'max:255'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'perPage' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $query = Ticket::query()
            ->select(['id', 'ticket_id', 'attendee_name', 'attendee_email', 'tier', 'status', 'checked_in', 'checked_in_at', 'event_id', 'created_at'])
            ->with(['event:id,title', 'user:id,name,email'])
            ->when($validated['event_id'] ?? null, fn ($q, $eventId) => $q->where('event_id', $eventId))
            ->when($validated['status'] ?? null, fn ($q, $status) => $q->where('status', $status))
            ->when($validated['search'] ?? null, function ($q, $search) {
                $like = LikeSearch::pattern($search);
                $q->where(fn ($sub) => $sub
                    ->whereRaw(LikeSearch::clause('ticket_id'), [$like])
                    ->orWhereRaw(LikeSearch::clause('attendee_name'), [$like])
                    ->orWhereRaw(LikeSearch::clause('attendee_email'), [$like]));
            });

        $tickets = $query->orderByDesc('created_at')
            ->paginate(AdminPagination::perPage($validated['perPage'] ?? $validated['per_page'] ?? null));

        // Attendee PII access audit (confidential).
        $this->auditLogService->log('admin_tickets_viewed', 'ticket', $request->user()->id, [
            'search' => $validated['search'] ?? null,
            'event_id' => $validated['event_id'] ?? null,
            'result_count' => $tickets->total(),
        ], $request->user()->id);

        return response()->json($tickets);
    }

    public function show(Request $request, string $id): JsonResponse
    {
        $ticket = Ticket::select(['id', 'ticket_id', 'attendee_name', 'attendee_email', 'tier', 'status', 'checked_in', 'checked_in_at', 'checked_in_by', 'event_id', 'created_at'])
            ->with(['event:id,title', 'user:id,name,email'])
            ->findOrFail($id);

        $this->auditLogService->log('admin_ticket_viewed', 'ticket', $ticket->id, [], $request->user()->id);

        return response()->json($ticket);
    }

    /**
     * Purge is destructive and irreversible: maker-checker.
     * Returns 202 with a pending approval; a second admin approves
     * via POST /admin/approvals/{id}/approve, which anonymizes the
     * ticket and writes an anonymized (no PII) audit row.
     */
    public function purge(Request $request, string $id): JsonResponse
    {
        $validated = $request->validate([
            'reason' => ['nullable', 'string', 'max:500'],
        ]);

        $ticket = Ticket::find($id);
        if (! $ticket) {
            return response()->json([
                'success' => false,
                'message' => 'Ticket not found.',
            ], 404);
        }
        if ($ticket->status === 'purged') {
            return response()->json([
                'success' => false,
                'message' => 'Ticket already purged.',
            ], 409);
        }

        $approval = app(AdminApprovalService::class)->request(
            AdminApprovalRequest::TYPE_TICKET_PURGE,
            $request->user(),
            'ticket',
            (string) $ticket->id,
            ['reason' => $validated['reason'] ?? null, 'ticket_id' => $ticket->ticket_id],
            $validated['reason'] ?? null,
        );

        return response()->json([
            'success' => true,
            'message' => 'Ticket purge requires second admin approval.',
            'requires_second_approval' => true,
            'approval' => $approval->toPublicArray(),
            'ticketId' => $ticket->ticket_id,
            'ticket_id' => $ticket->ticket_id,
        ], 202);
    }
}

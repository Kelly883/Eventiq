<?php

namespace App\Features\admin\Controllers;

use App\Features\Checkout\Models\Ticket;
use App\Features\CheckIn\Models\CheckIn;
use App\Features\Compliance\Jobs\PurgeTicketJob;
use App\Features\Compliance\Services\AuditLogService;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class AdminTicketController extends Controller
{
    public function __construct(
        private AuditLogService $auditLogService
    ) {}

    public function index(Request $request)
    {
        $query = Ticket::query()
            ->select(['id', 'ticket_id', 'attendee_name', 'attendee_email', 'tier', 'status', 'checked_in', 'checked_in_at', 'event_id', 'created_at'])
            ->with(['event:id,title', 'user:id,name,email']);

        if ($eventId = $request->query('event_id')) {
            $query->where('event_id', $eventId);
        }

        if ($status = $request->query('status')) {
            $query->where('status', $status);
        }

        if ($search = $request->query('search')) {
            $query->where(function ($q) use ($search) {
                $q->where('ticket_id', 'like', "%{$search}%")
                  ->orWhere('attendee_name', 'like', "%{$search}%")
                  ->orWhere('attendee_email', 'like', "%{$search}%");
            });
        }

        $perPage = (int) ($request->query('per_page', 25));
        $tickets = $query->orderByDesc('created_at')->paginate($perPage);

        return response()->json($tickets);
    }

    public function show(Request $request, string $id)
    {
        $ticket = Ticket::select(['id', 'ticket_id', 'attendee_name', 'attendee_email', 'tier', 'status', 'checked_in', 'checked_in_at', 'checked_in_by', 'event_id', 'created_at'])
            ->with(['event:id,title', 'user:id,name,email'])
            ->findOrFail($id);

        return response()->json($ticket);
    }

    public function purge(Request $request, string $id)
    {
        $request->validate([
            'reason' => ['nullable', 'string', 'max:500'],
        ]);

        if (! uuid_is_valid($id)) {
            return response()->json([
                'success' => false,
                'message' => 'Invalid ticket ID format.',
            ], 422);
        }

        $ticket = Ticket::find($id);

        if (!$ticket) {
            return response()->json([
                'success' => false,
                'message' => 'Ticket not found.',
            ], 404);
        }

        $adminId = $request->user()?->id;

        $purged = DB::transaction(function () use ($ticket, $adminId, $request) {
            $oldValues = [
                'ticket_id' => $ticket->ticket_id,
                'attendee_name' => $ticket->attendee_name,
                'attendee_email' => $ticket->attendee_email,
                'qr_code_data' => $ticket->qr_code_data ? '[REDACTED]' : null,
                'qr_code_secret' => $ticket->qr_code_secret ? '[REDACTED]' : null,
                'status' => $ticket->status,
                'checked_in' => $ticket->checked_in,
                'checked_in_at' => $ticket->checked_in_at,
                'checked_in_by' => $ticket->checked_in_by,
            ];

            $ticket->attendee_name = null;
            $ticket->attendee_email = null;
            $ticket->qr_code_data = null;
            $ticket->qr_code_secret = null;
            $ticket->status = 'purged';
            $ticket->checked_in = false;
            $ticket->checked_in_at = null;
            $ticket->checked_in_by = null;
            $ticket->qr_code_generated_at = null;
            $ticket->qr_code_expires_at = null;
            $ticket->qr_code_scanned_count = 0;
            $ticket->last_qr_scan_at = null;
            $ticket->first_scanned_at = null;
            $ticket->save();

            $checkInCount = CheckIn::where('ticket_id', $ticket->id)->count();

            $this->auditLogService->log(
                'ticket.purged',
                'ticket',
                $ticket->id,
                [
                    'ticket_id' => $ticket->ticket_id,
                    'event_id' => $ticket->event_id,
                    'reason' => $request->input('reason'),
                    'old_values' => $oldValues,
                    'check_in_records_preserved' => $checkInCount,
                    'admin_ip' => $request->ip(),
                    'admin_user_agent' => $request->userAgent(),
                ],
                $adminId
            );

            return $checkInCount;
        });

        return response()->json([
            'success' => true,
            'message' => 'Ticket purged successfully.',
            'ticketId' => $ticket->ticket_id,
            'checkInsPreserved' => $purged,
            // Legacy snake_case keys kept for existing consumers.
            'ticket_id' => $ticket->ticket_id,
            'check_ins_preserved' => $purged,
        ]);
    }
}

<?php

namespace App\Features\QRCodeTicketing\Controllers;

use App\Features\Checkout\Models\Ticket;
use App\Features\CheckIn\Policies\CheckInPolicy;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Symfony\Component\HttpFoundation\StreamedResponse;

class VenueCheckInController extends Controller
{
    public function __construct(private readonly CheckInPolicy $checkInPolicy)
    {
    }

    /**
     * POST /api/venue/check-in/manual
     */
    public function manualCheckIn(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can perform manual check-ins.');
        }

        $validated = $request->validate([
            'event_id' => ['required', 'string'],
            'ticket_id' => ['required', 'string'],
        ]);

        $event = \App\Models\Event::find($validated['event_id']);
        if (!$event) {
            return response()->json(['success' => false, 'message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['success' => false, 'message' => 'You are not authorized to access this event.'], 403);
        }

        $outcome = null;

        try {
            DB::transaction(function () use ($validated, $user, &$outcome) {
                $ticket = Ticket::where('event_id', $validated['event_id'])
                    ->where('ticket_id', $validated['ticket_id'])
                    ->lockForUpdate()
                    ->first();

                if (!$ticket) {
                    $outcome = ['status' => 404, 'body' => ['success' => false, 'message' => 'Ticket not found.']];
                    return;
                }

                if ($ticket->status === 'checked_in' || $ticket->checked_in) {
                    $outcome = ['status' => 200, 'body' => [
                        'success' => true,
                        'message' => 'Ticket already checked in.',
                        'data' => [
                            'ticket_id' => $ticket->id,
                            'ticket_reference' => $ticket->ticket_id,
                            'status' => 'checked_in',
                            'checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                            'is_duplicate' => true,
                        ],
                    ]];
                    return;
                }

                if ($ticket->status !== 'valid') {
                    $outcome = ['status' => 422, 'body' => [
                        'success' => false,
                        'message' => 'Ticket is not valid for check-in.',
                        'data' => ['ticket_id' => $ticket->id, 'status' => $ticket->status],
                    ]];
                    return;
                }

                $hasFraud = \App\Features\Fraud\Models\FraudEvent::where('ticket_id', $ticket->id)
                    ->whereIn('status', ['flagged', 'auto_blocked'])
                    ->exists();

                if ($hasFraud) {
                    $outcome = ['status' => 403, 'body' => [
                        'success' => false,
                        'message' => 'Ticket blocked due to fraud investigation.',
                        'data' => ['ticket_id' => $ticket->id, 'status' => $ticket->status],
                    ]];
                    return;
                }

                $now = now();
                $ticket->update([
                    'status' => 'checked_in',
                    'checked_in' => true,
                    'checked_in_at' => $now,
                    'checked_in_by' => $user->id,
                    'last_qr_scan_at' => $now,
                    'qr_nonce' => null,
                    'sync_status' => 'synced',
                ]);
                $ticket->increment('qr_code_scanned_count');

                \App\Models\AuditLog::create([
                    'action' => 'manual_check_in',
                    'target_type' => Ticket::class,
                    'target_id' => $ticket->id,
                    'user_id' => $user->id,
                    'metadata' => [
                        'ticket_id' => $ticket->ticket_id,
                        'event_id' => $ticket->event_id,
                        'method' => 'manual',
                    ],
                    'ip_address' => request()->ip(),
                ]);

                $outcome = ['status' => 200, 'body' => [
                    'success' => true,
                    'message' => 'Manual check-in processed successfully.',
                    'data' => [
                        'ticket_id' => $ticket->id,
                        'ticket_reference' => $ticket->ticket_id,
                        'status' => 'checked_in',
                        'checked_in_at' => $now->toDateTimeString(),
                        'checked_in_by' => $user->id,
                    ],
                ]];
            });
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::error('Manual check-in failed: ' . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'Check-in failed. Please try again.'], 500);
        }

        return response()->json($outcome['body'], $outcome['status']);
    }

    /**
     * GET /api/venue/check-in/search
     */
    public function search(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can search check-ins.');
        }

        $validated = $request->validate([
            'event_id' => ['required', 'string'],
            'query' => ['required', 'string', 'min:2'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:50'],
        ]);

        $eventId = $validated['event_id'];
        $query = $validated['query'];
        $limit = $validated['limit'] ?? 10;

        $event = \App\Models\Event::find($eventId);
        if (!$event) {
            return response()->json(['success' => false, 'message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['success' => false, 'message' => 'You are not authorized to access this event.'], 403);
        }

        $escaped = addcslashes(strtolower($query), '\\%_');
        $pattern = '%' . $escaped . '%';

        $results = Ticket::where('tickets.event_id', $eventId)
            ->where(function ($q) use ($pattern, $query) {
                $q->whereRaw('LOWER(tickets.ticket_id) = ?', [strtolower($query)])
                    ->orWhereRaw("LOWER(tickets.attendee_email) LIKE ? ESCAPE '\\'", [$pattern])
                    ->orWhereRaw("LOWER(tickets.attendee_name) LIKE ? ESCAPE '\\'", [$pattern]);
            })
            ->orderBy('checked_in_at', 'desc')
            ->limit($limit)
            ->get()
            ->map(function ($t) use ($query) {
                $email = $t->attendee_email;
                if ($email !== null && $email !== '' && stripos($email, $query) === false) {
                    $atPos = strpos($email, '@');
                    $email = $atPos !== false
                        ? substr($email, 0, 1) . '***@' . substr($email, $atPos + 1)
                        : substr($email, 0, 1) . '***';
                }

                return [
                    'ticket_id' => $t->id,
                    'ticket_reference' => $t->ticket_id,
                    'attendee_name' => $t->attendee_name,
                    'attendee_email' => $email,
                    'status' => $t->status,
                    'checked_in_at' => $t->checked_in_at?->toDateTimeString(),
                    'checked_in_by' => $t->checked_in_by,
                ];
            });

        return response()->json([
            'success' => true,
            'data' => [
                'query' => $query,
                'results_count' => $results->count(),
                'results' => $results,
            ],
        ]);
    }

    /**
     * GET /api/venue/check-in/stats/{event}
     */
    public function stats(Request $request, string $eventId)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can view check-in stats.');
        }

        $event = \App\Models\Event::withTrashed()->find($eventId);
        if (!$event) {
            return response()->json(['success' => false, 'message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['success' => false, 'message' => 'You are not authorized to access this event.'], 403);
        }

        $validated = $request->validate([
            'lastUpdateAt' => ['nullable', 'date'],
            'last_update_at' => ['nullable', 'date'],
            'lastUpdate' => ['nullable', 'date'],
        ]);
        $lastUpdateAt = $validated['lastUpdateAt'] ?? $validated['last_update_at'] ?? $validated['lastUpdate'] ?? null;

        $totalCapacity = Ticket::where('event_id', $eventId)
            ->where(function ($q) {
                $q->whereNull('status')->orWhereNotIn('status', ['void', 'purged', 'refunded']);
            })
            ->count();

        $totalCheckedIn = Ticket::where('event_id', $eventId)->where('status', 'checked_in')->count();

        $newCheckInsSince = $totalCheckedIn;
        if ($lastUpdateAt) {
            $newCheckInsSince = Ticket::where('event_id', $eventId)
                ->where('status', 'checked_in')
                ->where('checked_in_at', '>', $lastUpdateAt)
                ->count();
        }

        $totalVoid = Ticket::where('event_id', $eventId)->where('status', 'void')->count();
        $totalRemaining = max(0, $totalCapacity - $totalCheckedIn);
        $checkInRate = $totalCapacity > 0 ? (float) round(($totalCheckedIn / $totalCapacity) * 100, 1) : 0.0;

        return response()->json([
            'success' => true,
            'data' => [
                'event_id' => $eventId,
                'total_capacity' => $totalCapacity,
                'total_checked_in' => $totalCheckedIn,
                'new_check_ins_since' => $newCheckInsSince,
                'total_remaining' => $totalRemaining,
                'total_void' => $totalVoid,
                'check_in_rate' => $checkInRate,
                'last_update_at' => now()->toDateTimeString(),
            ],
        ]);
    }

    /**
     * GET /api/venue/check-in/export/{event}
     */
    public function export(Request $request, string $eventId)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can export check-ins.');
        }

        $validated = $request->validate([
            'format' => ['nullable', 'in:csv,json'],
            'include_no_shows' => ['nullable', 'boolean'],
            'includeNoShows' => ['nullable', 'boolean'],
            'start_time' => ['nullable', 'date'],
            'end_time' => ['nullable', 'date'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:1000'],
        ]);

        $event = \App\Models\Event::withTrashed()->find($eventId);
        if (!$event) {
            return response()->json(['success' => false, 'message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['success' => false, 'message' => 'You are not authorized to access this event.'], 403);
        }

        $format = $validated['format'] ?? 'csv';
        $includeNoShows = $validated['include_no_shows'] ?? $validated['includeNoShows'] ?? false;
        $startTime = $validated['start_time'] ?? null;
        $endTime = $validated['end_time'] ?? null;
        $page = $validated['page'] ?? 1;
        $perPage = $validated['per_page'] ?? 20;

        $query = Ticket::where('event_id', $eventId)
            ->where(function ($q) use ($includeNoShows) {
                $q->where('status', 'checked_in');
                if ($includeNoShows) {
                    $q->orWhere('status', 'valid');
                }
            });

        if ($startTime) {
            $query->where('checked_in_at', '>=', $startTime);
        }
        if ($endTime) {
            if (preg_match('/^\d{4}-\d{2}-\d{2}$/', trim((string) $endTime))) {
                $query->where('checked_in_at', '<', \Carbon\Carbon::parse($endTime)->addDay());
            } else {
                $query->where('checked_in_at', '<=', $endTime);
            }
        }

        if ($format === 'json') {
            $tickets = $query->orderBy('checked_in_at', 'desc')->paginate($perPage, ['*'], 'page', $page);

            $records = $tickets->map(fn ($t) => [
                'ticket_id' => $t->id,
                'ticket_reference' => $t->ticket_id,
                'attendee_name' => $t->attendee_name,
                'attendee_email' => $t->attendee_email,
                'status' => $t->status,
                'checked_in_at' => $t->checked_in_at?->toDateTimeString(),
                'checked_in_by' => $t->checked_in_by,
            ]);

            \App\Models\AuditLog::create([
                'action' => 'check_in_export',
                'target_type' => \App\Models\Event::class,
                'target_id' => $event->id,
                'user_id' => $user->id,
                'metadata' => [
                    'format' => 'json',
                    'total_records' => $tickets->total(),
                    'include_no_shows' => $includeNoShows,
                    'start_time' => $startTime,
                    'end_time' => $endTime,
                ],
                'ip_address' => request()->ip(),
            ]);

            return response()->json([
                'success' => true,
                'data' => [
                    'event_id' => $eventId,
                    'format' => 'json',
                    'exported_at' => now()->toDateTimeString(),
                    'total_records' => $tickets->total(),
                    'per_page' => $tickets->perPage(),
                    'current_page' => $tickets->currentPage(),
                    'last_page' => $tickets->lastPage(),
                    'records' => $records,
                ],
            ]);
        }

        $tickets = $query->orderBy('checked_in_at', 'desc')->limit(5000)->get();

        \App\Models\AuditLog::create([
            'action' => 'check_in_export',
            'target_type' => \App\Models\Event::class,
            'target_id' => $event->id,
            'user_id' => $user->id,
            'metadata' => [
                'format' => 'csv',
                'total_records' => $tickets->count(),
                'include_no_shows' => $includeNoShows,
                'start_time' => $startTime,
                'end_time' => $endTime,
            ],
            'ip_address' => request()->ip(),
        ]);

        $data = $tickets->map(fn ($t) => [
            'ticket_id' => $t->id,
            'ticket_reference' => $t->ticket_id,
            'attendee_name' => $t->attendee_name,
            'attendee_email' => $t->attendee_email,
            'status' => $t->status,
            'checked_in_at' => $t->checked_in_at?->toDateTimeString(),
            'checked_in_by' => $t->checked_in_by,
        ]);

        // CSV export
        $filename = 'checkins_' . $eventId . '_' . now()->format('Y-m-d_His') . '.csv';

        return response()->stream(function () use ($data) {
            $output = fopen('php://output', 'w');

            // Header row
            fputcsv($output, ['Ticket ID', 'Ticket Reference', 'Attendee Name', 'Attendee Email', 'Status', 'Checked In At', 'Checked In By']);

            $csvSafe = function ($value) {
                $value = (string) ($value ?? '');
                return preg_match('/^\s*[=+\-@|]/', $value) ? "'" . $value : $value;
            };

            foreach ($data as $row) {
                fputcsv($output, [
                    $csvSafe($row['ticket_id']),
                    $csvSafe($row['ticket_reference']),
                    $csvSafe($row['attendee_name']),
                    $csvSafe($row['attendee_email']),
                    $csvSafe($row['status']),
                    $csvSafe($row['checked_in_at'] ?? ''),
                    $csvSafe($row['checked_in_by'] ?? ''),
                ]);
            }

            fclose($output);
        }, 200, [
            'Content-Type' => 'text/csv',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
        ]);
    }
}

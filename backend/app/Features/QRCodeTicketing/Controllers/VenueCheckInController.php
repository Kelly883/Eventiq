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
            'event_id' => ['required'],
            'ticket_id' => ['required', 'string'],
        ]);

        $event = \App\Support\IdGuard::isBigintId($validated['event_id']) ? \App\Models\Event::find($validated['event_id']) : null;
        if (!$event) {
            return response()->json(['success' => false, 'message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['success' => false, 'message' => 'You are not authorized to access this event.'], 403);
        }

        // Shared check-in service: manual code is case-insensitive
        // (TCK- any case, or UUID), fraud hold covers order-level
        // events, ended is judged by event end, duplicate is a
        // conditional update, and check_ins + audit rows are written.
        $service = app(\App\Features\CheckIn\Services\CheckInService::class);
        $resolved = $service->resolveTicket($validated['ticket_id']);
        if (!$resolved) {
            return response()->json(['success' => false, 'message' => 'Ticket not found.'], 404);
        }

        try {
            $result = $service->checkIn($resolved, $user, [
                'selected_event_id' => $validated['event_id'],
                'method' => 'manual',
                'audit_action' => 'manual_check_in',
            ]);
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::error('Manual check-in failed: ' . $e->getMessage());
            return response()->json(['success' => false, 'message' => 'Check-in failed. Please try again.'], 500);
        }

        $ticket = $result['ticket'] ?? $resolved;
        $outcome = match ($result['outcome']) {
            'checked_in' => ['status' => 200, 'body' => [
                'success' => true,
                'message' => 'Manual check-in processed successfully.',
                'data' => [
                    'ticket_id' => $ticket->id,
                    'ticket_reference' => $ticket->ticket_id,
                    'status' => 'checked_in',
                    'checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                    'checked_in_by' => $user->id,
                ],
            ]],
            'duplicate' => ['status' => 200, 'body' => [
                'success' => true,
                'message' => 'Ticket already checked in.',
                'data' => [
                    'ticket_id' => $ticket->id,
                    'ticket_reference' => $ticket->ticket_id,
                    'status' => 'checked_in',
                    'checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                    'is_duplicate' => true,
                ],
            ]],
            'fraud_held' => ['status' => 403, 'body' => [
                'success' => false,
                'message' => 'Ticket blocked due to fraud investigation.',
                'reason' => 'fraud_held',
                'data' => ['ticket_id' => $ticket->id, 'status' => $ticket->status],
            ]],
            'event_mismatch' => ['status' => 422, 'body' => [
                'success' => false,
                'message' => 'Ticket does not belong to the selected event.',
                'reason' => 'event_mismatch',
                'data' => ['ticket_id' => $ticket->id, 'status' => $ticket->status],
            ]],
            'event_ended' => ['status' => 422, 'body' => [
                'success' => false,
                'message' => 'This event has ended.',
                'reason' => 'event_ended',
                'data' => ['ticket_id' => $ticket->id, 'status' => $ticket->status],
            ]],
            'forbidden' => ['status' => 403, 'body' => [
                'success' => false,
                'message' => 'You are not authorized to access this event.',
            ]],
            'not_found' => ['status' => 404, 'body' => ['success' => false, 'message' => 'Ticket not found.']],
            default => ['status' => 422, 'body' => [
                'success' => false,
                'message' => 'Ticket is not valid for check-in.',
                'reason' => 'invalid_status',
                'data' => ['ticket_id' => $ticket->id, 'status' => $ticket->status],
            ]],
        };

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
            'event_id' => ['required'],
            'query' => ['required', 'string'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:10'],
        ]);

        if (mb_strlen($validated['query']) < 2) {
            return response()->json(['success' => false, 'message' => 'Query must be at least 2 characters.'], 400);
        }

        $eventId = $validated['event_id'];
        $query = $validated['query'];
        $limit = $validated['limit'] ?? 10;

        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::find($eventId) : null;
        if (!$event) {
            return response()->json(['success' => false, 'message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['success' => false, 'message' => 'You are not authorized to access this event.'], 403);
        }

        // LikeSearch ESCAPE '!' — ESCAPE '\\' breaks PDO-pgsql.
        $pattern = \App\Support\LikeSearch::pattern(strtolower($query));

        $results = Ticket::where('tickets.event_id', $eventId)
            ->where(function ($q) use ($pattern, $query) {
                $q->whereRaw('LOWER(tickets.ticket_id) = ?', [strtolower($query)])
                    ->orWhereRaw("LOWER(tickets.attendee_email) LIKE ? ESCAPE '!'", [$pattern])
                    ->orWhereRaw("LOWER(tickets.attendee_name) LIKE ? ESCAPE '!'", [$pattern]);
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

        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::withTrashed()->find($eventId) : null;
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

        $totalCheckedIn = Ticket::where('event_id', $eventId)
            ->where(fn ($q) => $q->where('status', 'checked_in')->orWhere('checked_in', true)->orWhereNotNull('checked_in_at'))
            ->count();

        $newCheckInsSince = $totalCheckedIn;
        if ($lastUpdateAt) {
            // >= (start of the watermark's second) rather than >: with
            // second-precision timestamps, a strict > permanently misses
            // check-ins recorded in the same second as the watermark.
            // Tradeoff: boundary-second check-ins already included in the
            // previous poll's totals are recounted once in this delta.
            // total_checked_in always remains authoritative.
            $newCheckInsSince = Ticket::where('event_id', $eventId)
                ->where(fn ($q) => $q->where('status', 'checked_in')->orWhere('checked_in', true)->orWhereNotNull('checked_in_at'))
                ->where('checked_in_at', '>=', $lastUpdateAt)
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
        ], 200, [], JSON_PRESERVE_ZERO_FRACTION);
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

        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::withTrashed()->find($eventId) : null;
        if (!$event) {
            return response()->json(['success' => false, 'message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['success' => false, 'message' => 'You are not authorized to access this event.'], 403);
        }

        // Audit 2026-12-30 #17: assigned door staff are the
        // least-privileged event role — bulk export must not hand
        // them unmasked attendee emails (search/sync mask them).
        // Only admins and the event's own organizer keep raw emails,
        // mirroring CheckInController::export.
        $canSeeRawEmails = in_array($this->checkInPolicy->accessLevel($user, $event), ['admin', 'own'], true);
        $exportEmail = fn ($ticket) => $canSeeRawEmails
            ? $ticket->attendee_email
            : \App\Features\Delivery\Controllers\DeliveryController::maskRecipient($ticket->attendee_email);

        $format = $validated['format'] ?? 'csv';
        $includeNoShows = $validated['include_no_shows'] ?? $validated['includeNoShows'] ?? false;
        $startTime = $validated['start_time'] ?? null;
        $endTime = $validated['end_time'] ?? null;
        $page = $validated['page'] ?? 1;
        $perPage = $validated['per_page'] ?? 20;

        $endBound = null;
        $endExclusive = false;
        if ($endTime) {
            if (preg_match('/^\d{4}-\d{2}-\d{2}$/', trim((string) $endTime))) {
                $endBound = \Carbon\Carbon::parse($endTime)->addDay();
                $endExclusive = true;
            } else {
                $endBound = $endTime;
            }
        }

        // Time-range filters constrain checked-in tickets only; no-shows
        // (status=valid, checked_in_at null) are included whenever
        // includeNoShows is set, regardless of the range.
        $query = Ticket::where('event_id', $eventId)
            ->where(function ($q) use ($includeNoShows, $startTime, $endBound, $endExclusive) {
                $q->where(function ($checked) use ($startTime, $endBound, $endExclusive) {
                    $checked->where('status', 'checked_in');
                    if ($startTime) {
                        $checked->where('checked_in_at', '>=', $startTime);
                    }
                    if ($endBound) {
                        $endExclusive
                            ? $checked->where('checked_in_at', '<', $endBound)
                            : $checked->where('checked_in_at', '<=', $endBound);
                    }
                });
                if ($includeNoShows) {
                    $q->orWhere('status', 'valid');
                }
            });

        if ($format === 'json') {
            $tickets = $query->orderBy('checked_in_at', 'desc')->paginate($perPage, ['*'], 'page', $page);

            $records = $tickets->map(fn ($t) => [
                'ticket_id' => $t->id,
                'ticket_reference' => $t->ticket_id,
                'attendee_name' => $t->attendee_name,
                'attendee_email' => $exportEmail($t),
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

        $totalMatching = (clone $query)->count();
        $exportCap = 5000;

        \App\Models\AuditLog::create([
            'action' => 'check_in_export',
            'target_type' => \App\Models\Event::class,
            'target_id' => $event->id,
            'user_id' => $user->id,
            'metadata' => [
                'format' => 'csv',
                'total_records' => min($totalMatching, $exportCap),
                'total_matching' => $totalMatching,
                'include_no_shows' => $includeNoShows,
                'start_time' => $startTime,
                'end_time' => $endTime,
            ],
            'ip_address' => request()->ip(),
        ]);

        $filename = 'checkins_' . $eventId . '_' . now()->format('Y-m-d_His') . '.csv';

        $csvSafe = function ($value) {
            $value = (string) ($value ?? '');
            return preg_match('/^\s*[=+\-@|]/', $value) ? "'" . $value : $value;
        };

        // Stream in chunks instead of materializing the whole export in
        // memory; stops after the export cap.
        return response()->stream(function () use ($query, $csvSafe, $exportCap, $exportEmail) {
            $output = fopen('php://output', 'w');

            // Header row
            fputcsv($output, ['Ticket ID', 'Ticket Reference', 'Attendee Name', 'Attendee Email', 'Status', 'Checked In At', 'Checked In By']);

            $written = 0;
            $query->orderBy('checked_in_at', 'desc')
                ->chunk(500, function ($tickets) use ($output, $csvSafe, &$written, $exportCap, $exportEmail) {
                    foreach ($tickets as $t) {
                        if ($written >= $exportCap) {
                            return false;
                        }
                        fputcsv($output, [
                            $csvSafe($t->id),
                            $csvSafe($t->ticket_id),
                            $csvSafe($t->attendee_name),
                            $csvSafe($exportEmail($t)),
                            $csvSafe($t->status),
                            $csvSafe($t->checked_in_at?->toDateTimeString() ?? ''),
                            $csvSafe($t->checked_in_by ?? ''),
                        ]);
                        $written++;
                    }
                    return $written < $exportCap;
                });

            fclose($output);
        }, 200, [
            'Content-Type' => 'text/csv',
            'Content-Disposition' => 'attachment; filename="' . $filename . '"',
        ]);
    }
}

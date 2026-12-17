<?php

namespace App\Features\QRCodeTicketing\Controllers;

use App\Features\Checkout\Models\Ticket;
use App\Features\CheckIn\Policies\CheckInPolicy;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Fraud\Models\FraudEvent;
use App\Http\Controllers\Controller;
use App\Models\TicketTier;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

class TicketCheckInController extends Controller
{
    public function __construct(private readonly CheckInPolicy $checkInPolicy)
    {
    }

    /**
     * POST /api/tickets/:ticketId/check-in
     */
    public function checkIn(Request $request, string $ticketId)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can perform check-ins.');
        }

        $validated = $request->validate([
            'qr_code_data' => ['nullable', 'string'],
        ]);

        $outcome = null;

        try {
            DB::transaction(function () use ($ticketId, $user, &$outcome) {
                $ticket = Ticket::with(['event'])->lockForUpdate()->find($ticketId);

                if (!$ticket || !$ticket->event) {
                    $outcome = ['status' => 404, 'body' => ['message' => 'Ticket not found.']];
                    return;
                }

                if (!$this->checkInPolicy->canAccessEvent($user, $ticket->event)) {
                    $outcome = ['status' => 403, 'body' => ['message' => 'You are not authorized to check in tickets for this event.']];
                    return;
                }

                if ($ticket->checked_in || $ticket->status === 'checked_in') {
                    \App\Models\AuditLog::create([
                        'action' => 'check_in_duplicate',
                        'target_type' => 'ticket',
                        'target_id' => $ticket->id,
                        'user_id' => $user->id,
                        'metadata' => [
                            'ticket_id' => $ticket->ticket_id,
                            'event_id' => $ticket->event_id,
                            'method' => 'api',
                            'previous_checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                        ],
                        'ip_address' => request()->ip(),
                    ]);
                    $outcome = ['status' => 200, 'body' => [
                        'success' => true,
                        'message' => 'Ticket already checked in.',
                        'checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                        'is_duplicate' => true,
                    ]];
                    return;
                }

                if ($ticket->status !== 'valid') {
                    $outcome = ['status' => 422, 'body' => [
                        'success' => false,
                        'message' => 'Ticket is not valid for check-in.',
                        'reason' => $ticket->status === 'void' ? 'ticket_voided' : 'invalid_status',
                    ]];
                    return;
                }

                $hasFraud = FraudEvent::where('ticket_id', $ticket->id)
                    ->whereIn('status', ['flagged', 'auto_blocked'])
                    ->exists();

                if ($hasFraud) {
                    $outcome = ['status' => 403, 'body' => [
                        'success' => false,
                        'message' => 'Ticket blocked due to fraud investigation.',
                        'reason' => 'fraud_flagged',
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

                \Illuminate\Support\Facades\DB::table('tickets')
                    ->where('id', $ticket->id)
                    ->increment('qr_code_scanned_count');

                \App\Models\AuditLog::create([
                    'action' => 'check_in',
                    'target_type' => 'ticket',
                    'target_id' => $ticket->id,
                    'user_id' => $user->id,
                    'metadata' => [
                        'ticket_id' => $ticket->ticket_id,
                        'event_id' => $ticket->event_id,
                        'method' => 'api',
                    ],
                    'ip_address' => request()->ip(),
                ]);

                $outcome = ['status' => 200, 'body' => [
                    'success' => true,
                    'message' => 'Check-in processed successfully.',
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
            Log::error('Check-in failed: ' . $e->getMessage());
            return response()->json(['message' => 'Check-in failed. Please try again.'], 500);
        }

        return response()->json($outcome['body'], $outcome['status']);
    }

        /**
     * POST /api/tickets/:ticketId/void
     */
    public function void(Request $request, string $ticketId)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$user->hasRole('admin') && !$user->hasRole('organizer')) {
            abort(403, 'Only organizers or admins can void tickets.');
        }

        $validated = $request->validate([
            'reason' => ['required', 'string', 'max:500'],
            'fraud_event_id' => ['nullable', 'string'],
        ]);

        $outcome = null;

        try {
            DB::transaction(function () use ($ticketId, $user, $validated, &$outcome) {
                $ticket = Ticket::with(['event', 'order'])->lockForUpdate()->find($ticketId);

                if (!$ticket) {
                    $outcome = ['status' => 404, 'body' => ['message' => 'Ticket not found.']];
                    return;
                }

                if ($user->hasRole('organizer') && !$user->hasRole('admin')) {
                    $event = $ticket->event;
                    if (!$event || !$event->organizer || (string) $event->organizer->user_id !== (string) $user->id) {
                        $outcome = ['status' => 403, 'body' => ['message' => 'You can only void tickets for your own events.']];
                        return;
                    }
                }

                if ($ticket->status === 'void') {
                    $outcome = ['status' => 200, 'body' => ['message' => 'Ticket is already void.']];
                    return;
                }

                $oldStatus = $ticket->status;

                $ticket->update([
                    'status' => 'void',
                    'refund_status' => 'voided',
                    'qr_nonce' => null,
                ]);

                if ($ticket->ticket_tier_id) {
                    $tier = TicketTier::whereKey($ticket->ticket_tier_id)->lockForUpdate()->first();
                    if ($tier && $tier->sold_count > 0) {
                        $tier->decrement('sold_count');
                    }
                }

                if (!empty($validated['fraud_event_id'])) {
                    FraudEvent::where('id', $validated['fraud_event_id'])
                        ->where('ticket_id', $ticket->id)
                        ->update(['status' => 'confirmed_fraud']);
                }

                DeliveryEvent::create([
                    'ticket_id' => $ticket->id,
                    'user_id' => $ticket->user_id,
                    'event_id' => $ticket->event_id,
                    'order_id' => $ticket->order_id,
                    'channel' => 'email',
                    'status' => 'blocked',
                    'ticket_reference' => $ticket->ticket_id ?? $ticket->id,
                    'error_message' => 'Ticket voided: ' . $validated['reason'],
                ]);

                \App\Models\AuditLog::create([
                    'action' => 'ticket_voided',
                    'target_type' => 'ticket',
                    'target_id' => $ticket->id,
                    'user_id' => $user->id,
                    'metadata' => [
                        'reason' => $validated['reason'],
                        'old_status' => $oldStatus,
                        'fraud_event_id' => $validated['fraud_event_id'] ?? null,
                    ],
                    'ip_address' => request()->ip(),
                ]);

                $outcome = ['status' => 200, 'body' => [
                    'success' => true,
                    'message' => 'Ticket has been voided.',
                    'data' => [
                        'ticket_id' => $ticket->id,
                        'status' => 'void',
                        'reason' => $validated['reason'],
                    ],
                ]];
            });
        } catch (\Throwable $e) {
            Log::error('Void ticket failed: ' . $e->getMessage());
            return response()->json(['message' => 'Failed to void ticket.'], 500);
        }

        return response()->json($outcome['body'], $outcome['status']);
    }

        /**
     * GET /api/venue/check-in/sync
     */
    public function syncCheckIns(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can access check-in sync.');
        }

        $validated = $request->validate([
            'event_id' => ['required', 'string'],
            'last_sync_at' => ['nullable', 'date'],
            'lastSyncAt' => ['nullable', 'date'],
            'lastSync' => ['nullable', 'date'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:500'],
        ]);

        $eventId = $validated['event_id'];
        $lastSyncAt = $validated['last_sync_at'] ?? $validated['lastSyncAt'] ?? $validated['lastSync'] ?? null;

        $event = \App\Models\Event::find($eventId);
        if (!$event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['message' => 'You are not authorized to access this event.'], 403);
        }

        $perPage = (int) ($validated['per_page'] ?? 100);
        $query = Ticket::where('event_id', $eventId)
            ->where('status', 'checked_in')
            ->with(['event', 'user']);

        if ($lastSyncAt) {
            $query->where('checked_in_at', '>', $lastSyncAt);
        }

        if ($lastSyncAt) {
            $checkIns = $query->orderBy('checked_in_at', 'asc')->orderBy('id', 'asc')->paginate($perPage);
        } else {
            $checkIns = $query->orderBy('checked_in_at', 'desc')->orderBy('id', 'desc')->paginate($perPage);
        }

        $totalCapacity = Ticket::where('event_id', $eventId)
            ->where(function ($q) {
                $q->whereNull('status')->orWhereNotIn('status', ['void', 'purged', 'refunded']);
            })
            ->count();
        $totalCheckedIn = Ticket::where('event_id', $eventId)->where('status', 'checked_in')->count();
        $remainingCapacity = max(0, $totalCapacity - $totalCheckedIn);

        return response()->json([
            'data' => [
                'check_ins' => $checkIns->map(fn ($t) => [
                    'id' => $t->id,
                    'ticket_id' => $t->ticket_id,
                    'status' => $t->status,
                    'checked_in_at' => $t->checked_in_at?->toDateTimeString(),
                    'attendee_name' => $t->attendee_name,
                    'attendee_email' => $t->attendee_email,
                ]),
                'pagination' => [
                    'current_page' => $checkIns->currentPage(),
                    'last_page' => $checkIns->lastPage(),
                    'per_page' => $checkIns->perPage(),
                    'total' => $checkIns->total(),
                ],
                'counters' => [
                    'total_capacity' => $totalCapacity,
                    'total_checked_in' => $totalCheckedIn,
                    'remaining_capacity' => $remainingCapacity,
                ],
            ],
            'synced_at' => now()->toDateTimeString(),
        ]);
    }

    /**
     * GET /api/organizer/events/:eventId/check-in-analytics
     */
    public function checkInAnalytics(Request $request, string $eventId)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        $validated = $request->validate([
            'start_date' => ['nullable', 'date'],
            'end_date' => ['nullable', 'date'],
        ]);

        $event = \App\Models\Event::withTrashed()->find($eventId);
        if (!$event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        // Authorization: only event owner or admin
        if (!$user->hasRole('admin')) {
            if (!$event->organizer || (string) $event->organizer->user_id !== (string) $user->id) {
                return response()->json(['message' => 'You are not authorized to view analytics for this event.'], 403);
            }
        }

        $startDate = $validated['start_date'] ?? null;
        $endDate = $validated['end_date'] ?? null;

        $rowsQuery = Ticket::where('event_id', $eventId)
            ->where('status', 'checked_in')
            ->select(['checked_in_at', 'tier']);

        if ($startDate) {
            $rowsQuery->where('checked_in_at', '>=', \Carbon\Carbon::parse($startDate));
        }
        if ($endDate) {
            if (preg_match('/^\d{4}-\d{2}-\d{2}$/', trim((string) $endDate))) {
                $rowsQuery->where('checked_in_at', '<', \Carbon\Carbon::parse($endDate)->addDay());
            } else {
                $rowsQuery->where('checked_in_at', '<=', \Carbon\Carbon::parse($endDate));
            }
        }

        $rows = $rowsQuery->get();
        $totalCheckedIn = $rows->count();
        $totalTickets = Ticket::where('event_id', $eventId)
            ->where(function ($q) {
                $q->whereNull('status')->orWhereNotIn('status', ['void', 'purged', 'refunded']);
            })
            ->count();
        $checkInRate = $totalTickets > 0 ? round(($totalCheckedIn / $totalTickets) * 100, 1) : 0;

        $byHourCounts = [];
        foreach ($rows as $row) {
            if ($row->checked_in_at) {
                $hour = $row->checked_in_at->format('H');
                $byHourCounts[$hour] = ($byHourCounts[$hour] ?? 0) + 1;
            }
        }
        ksort($byHourCounts);
        $byHour = collect($byHourCounts);

        $peakCheckInHour = 0;
        $peakCount = 0;
        foreach ($byHourCounts as $hour => $cnt) {
            if ($cnt > $peakCount) {
                $peakCount = $cnt;
                $peakCheckInHour = (int) $hour;
            }
        }

        $byTier = $rows
            ->groupBy(fn ($row) => (string) ($row->tier ?? ''))
            ->map(fn ($group) => [
                'count' => $group->count(),
                'percentage' => $totalCheckedIn > 0 ? round(($group->count() / $totalCheckedIn) * 100, 1) : 0,
            ]);

        $eventStart = $event->start_datetime;
        $averageCheckInTime = 0;
        if ($totalCheckedIn > 0 && $eventStart) {
            $diffs = $rows
                ->filter(fn ($row) => $row->checked_in_at !== null)
                ->map(fn ($row) => (float) $eventStart->diffInMinutes($row->checked_in_at, false));
            $averageCheckInTime = $diffs->isNotEmpty() ? round($diffs->avg(), 1) : 0;
        }

        return response()->json([
            'data' => [
                'event_id' => $eventId,
                'event_title' => $event->title,
                'total_checked_in' => $totalCheckedIn,
                'total_tickets' => $totalTickets,
                'check_in_rate' => $checkInRate,
                'peak_check_in_hour' => $peakCheckInHour,
                'average_check_in_time_minutes' => $averageCheckInTime,
                'check_ins_by_hour' => $byHour,
                'check_ins_by_tier' => $byTier,
                'generated_at' => now()->toDateTimeString(),
            ],
        ]);
    }

        /**
     * GET /api/venue/check-in/pending-sync
     *
     * Returns tickets that still need to be synced (sync_status != 'synced').
     * Used by offline devices to discover unsynced tickets.
     */
    public function pendingSync(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can access pending sync.');
        }

        $validated = $request->validate([
            'event_id' => ['required', 'string'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max' => 500],
        ]);

        $eventId = $validated['event_id'];
        $perPage = $validated['per_page'] ?? 100;

        $event = \App\Models\Event::find($eventId);
        if (!$event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['message' => 'You are not authorized to access this event.'], 403);
        }

        $query = Ticket::where('event_id', $eventId)
            ->where('status', 'checked_in')
            ->where('sync_status', '!=', 'synced')
            ->with(['user']);

        $pending = $query->orderBy('checked_in_at', 'desc')->paginate($perPage);

        $totalPending = Ticket::where('event_id', $eventId)
            ->where('status', 'checked_in')
            ->where('sync_status', '!=', 'synced')
            ->count();

        $totalCheckedIn = Ticket::where('event_id', $eventId)
            ->where('status', 'checked_in')
            ->count();

        return response()->json([
            'data' => [
                'tickets' => $pending->map(fn ($t) => [
                    'id' => $t->id,
                    'ticket_id' => $t->ticket_id,
                    'status' => $t->status,
                    'checked_in_at' => $t->checked_in_at?->toDateTimeString(),
                    'sync_status' => $t->sync_status,
                    'attendee_name' => $t->attendee_name,
                    'attendee_email' => $t->attendee_email,
                ]),
                'pagination' => [
                    'current_page' => $pending->currentPage(),
                    'last_page' => $pending->lastPage(),
                    'per_page' => $pending->perPage(),
                    'total' => $pending->total(),
                ],
                'counters' => [
                    'total_pending' => $totalPending,
                    'total_checked_in' => $totalCheckedIn,
                ],
            ],
        ]);
    }

    /**
     * POST /api/venue/check-in/bulk
     */
    public function bulkCheckIn(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can perform bulk check-ins.');
        }

        $validated = $request->validate([
            'event_id' => ['required', 'string'],
            'ticket_ids' => ['required', 'array', 'max:100'],
            'ticket_ids.*' => ['required', 'string'],
        ]);

        $eventId = $validated['event_id'];
        $ticketIds = $validated['ticket_ids'];

        $event = \App\Models\Event::find($eventId);
        if (!$event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['message' => 'You are not authorized to check in tickets for this event.'], 403);
        }

        $results = [];

        // Deduplicate ticket IDs to avoid double-processing
        $uniqueTicketIds = array_values(array_unique($ticketIds));

        DB::transaction(function () use ($uniqueTicketIds, $ticketIds, $eventId, $user, &$results) {
        // Fraud flags are loaded inside the transaction (same freshness
        // guarantee as the locked ticket fetch) to avoid a stale-read window.
        $fraudTicketIds = FraudEvent::whereIn('ticket_id', $uniqueTicketIds)
            ->whereIn('status', ['flagged', 'auto_blocked'])
            ->pluck('ticket_id')
            ->all();

        // Bulk fetch all tickets in a single query to avoid N+1
        $tickets = Ticket::whereIn('id', $uniqueTicketIds)->orderBy('id')->lockForUpdate()->get()->keyBy('id');

        foreach ($ticketIds as $tid) {
            $ticket = $tickets->get($tid);

            if (!$ticket) {
                $results[] = ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket not found'];
                continue;
            }

            if ($ticket->event_id != $eventId) {
                $results[] = ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket does not belong to this event'];
                continue;
            }

            if ($ticket->checked_in || $ticket->status === 'checked_in') {
                $results[] = ['ticket_id' => $tid, 'success' => true, 'message' => 'Already checked in'];
                continue;
            }

            if (in_array($ticket->id, $fraudTicketIds, true)) {
                $results[] = ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket blocked due to fraud investigation'];
                continue;
            }

            if ($ticket->status !== 'valid') {
                $results[] = ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket is not valid'];
                continue;
            }

            $results[] = ['ticket_id' => $tid, 'success' => true, 'message' => 'Checked in', 'pending' => true];
        }

        // Perform all updates in the same transaction as the locked fetch
        $pendingIds = array_values(array_unique(collect($results)->where('pending', true)->pluck('ticket_id')->toArray()));
        if (!empty($pendingIds)) {
            {
                $now = now();
                Ticket::whereIn('id', $pendingIds)->update([
                    'status' => 'checked_in',
                    'checked_in' => true,
                    'checked_in_at' => $now,
                    'checked_in_by' => $user->id,
                    'sync_status' => 'synced',
                ]);

                // Increment scan counts via raw update (avoids N+1)
                \Illuminate\Support\Facades\DB::table('tickets')
                    ->whereIn('id', $pendingIds)
                    ->increment('qr_code_scanned_count');

                // Bulk create audit logs
                $auditLogs = array_map(fn ($id) => [
                    'id' => (string) \Illuminate\Support\Str::uuid(),
                    'action' => 'bulk_check_in',
                    'target_type' => 'ticket',
                    'target_id' => $id,
                    'user_id' => $user->id,
                    'metadata' => json_encode(\App\Support\AuditSanitizer::sanitizeJsonField(['method' => 'bulk_api'])),
                    'ip_address' => request()->ip(),
                    'created_at' => $now,
                    'updated_at' => $now,
                ], $pendingIds);
                \App\Models\AuditLog::insert($auditLogs);
            }
        }
        });

        // Remove pending flag from results
        $results = array_map(function ($r) {
            unset($r['pending']);
            return $r;
        }, $results);

        // Counts reflect unique tickets, so duplicated IDs in one payload
        // do not inflate totals (results still carry one entry per input).
        $successCount = collect($results)->where('success', true)->pluck('ticket_id')->unique()->count();
        $failureCount = collect($results)->where('success', false)->pluck('ticket_id')->unique()->count();

        return response()->json([
            'data' => [
                'total_processed' => count($ticketIds),
                'success_count' => $successCount,
                'failure_count' => $failureCount,
                'results' => $results,
            ],
        ]);
    }

    /**
     * POST /api/venue/check-in/detect-duplicate
     */
    public function detectDuplicate(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can detect duplicates.');
        }

        $validated = $request->validate([
            'event_id' => ['required', 'string'],
            'qr_code_data' => ['nullable', 'string'],
            'ticket_id' => ['nullable', 'string'],
        ]);

        $eventId = $validated['event_id'];
        $qrCodeData = $validated['qr_code_data'] ?? null;
        $ticketId = $validated['ticket_id'] ?? null;

        if (!$ticketId && !$qrCodeData) {
            return response()->json([
                'data' => [
                    'is_duplicate' => false,
                    'risk_level' => 'high',
                    'message' => 'Either qr_code_data or ticket_id is required.',
                ],
            ], 422);
        }
        $resolvedTicketId = $ticketId;

        if ($qrCodeData) {
            try {
                $payload = \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::decrypt($qrCodeData);
                if (!$payload || !isset($payload['signature'])) {
                    return response()->json([
                        'data' => [
                            'is_duplicate' => false,
                            'risk_level' => 'high',
                            'message' => 'QR code signature is invalid.',
                        ],
                    ]);
                }
                $signature = $payload['signature'];
                unset($payload['signature']);
                if (!\App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::verifySignature($payload, $signature)) {
                    return response()->json([
                        'data' => [
                            'is_duplicate' => false,
                            'risk_level' => 'high',
                            'message' => 'QR code signature is invalid.',
                        ],
                    ]);
                }
                $resolvedTicketId = $payload['ticket_id'] ?? $ticketId;
            } catch (\Throwable $e) {
                return response()->json([
                    'data' => [
                        'is_duplicate' => false,
                        'risk_level' => 'high',
                        'message' => 'QR code signature is invalid.',
                    ],
                ]);
            }
        }

        if (!$resolvedTicketId) {
            return response()->json([
                'data' => [
                    'is_duplicate' => false,
                    'risk_level' => 'high',
                    'message' => 'Could not determine ticket ID.',
                ],
            ]);
        }

        $ticket = Ticket::with(['event'])->find($resolvedTicketId);

        if (!$ticket) {
            return response()->json([
                'data' => [
                    'ticket_id' => $resolvedTicketId,
                    'is_duplicate' => false,
                    'risk_level' => 'high',
                    'message' => 'Ticket not found.',
                ],
            ]);
        }

        if (!$ticket->event) {
            return response()->json([
                'data' => [
                    'ticket_id' => $resolvedTicketId,
                    'is_duplicate' => false,
                    'risk_level' => 'high',
                    'message' => 'Ticket not found.',
                ],
            ], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $ticket->event)) {
            return response()->json([
                'data' => [
                    'ticket_id' => $resolvedTicketId,
                    'is_duplicate' => false,
                    'risk_level' => 'high',
                    'message' => 'You are not authorized to access this ticket.',
                ],
            ], 403);
        }

        $isDuplicate = $ticket->checked_in || $ticket->status === 'checked_in';
        $previousCheckInAt = $isDuplicate ? $ticket->checked_in_at : null;
        $previousCheckInBy = $isDuplicate ? $ticket->checked_in_by : null;

        // Check fraud events
        $fraudCount = \App\Features\Fraud\Models\FraudEvent::where('ticket_id', $ticket->id)->count();
        $riskLevel = $fraudCount > 0 ? 'high' : ($isDuplicate ? 'medium' : 'low');

        return response()->json([
            'data' => [
                'ticket_id' => $resolvedTicketId,
                'is_duplicate' => $isDuplicate,
                'previous_check_in_at' => $previousCheckInAt?->toDateTimeString(),
                'previous_check_in_by' => $previousCheckInBy,
                'risk_level' => $riskLevel,
                'message' => $isDuplicate
                    ? 'Ticket was already checked in at ' . ($previousCheckInAt?->toDateTimeString() ?? 'unknown')
                    : 'Ticket is valid for check-in.',
            ],
        ]);
    }

    /**
     * POST /api/venue/check-in/offline-sync
     *
     * Server-authoritative sync: the stored `checked_in_at` is always the
     * server time at sync, which prevents device-clock tampering from
     * corrupting analytics or bypassing time-based fraud checks. The
     * device-reported time is preserved separately in `device_checked_in_at`
     * (past device times within the event window are accepted), and the
     * optional client `scan_id` makes re-syncs idempotent: replaying the
     * same scan returns `synced` instead of a conflict. Device times more
     * than the clock-skew tolerance (10 minutes) in the future are rejected.
     */
    public function offlineSync(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can sync offline check-ins.');
        }

        $localCheckInsInput = $request->input('local_check_ins', []);
        if (is_array($localCheckInsInput)) {
            foreach ($localCheckInsInput as $idx => $entry) {
                if (is_array($entry)) {
                    $scanId = $entry['scan_id'] ?? $entry['client_scan_id'] ?? $entry['device_scan_id'] ?? null;
                    $localCheckInsInput[$idx]['scan_id'] = ($scanId === '' ? null : $scanId);
                }
            }
            $request->merge(['local_check_ins' => $localCheckInsInput]);
        }

        $validated = $request->validate([
            'event_id' => ['required', 'string'],
            'local_check_ins' => ['nullable', 'array', 'max:500'],
            'local_check_ins.*.ticket_id' => ['required', 'string'],
            'local_check_ins.*.checked_in_at' => ['required', 'date'],
            'local_check_ins.*.scan_id' => ['nullable', 'string', 'max:64'],
            'last_sync_at' => ['nullable', 'date'],
        ]);

        $eventId = $validated['event_id'];
        $localCheckIns = $validated['local_check_ins'] ?? [];

        $event = \App\Models\Event::find($eventId);
        if (!$event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['message' => 'You are not authorized to sync check-ins for this event.'], 403);
        }

        $synced = 0;
        $conflicts = 0;
        $results = [];
        $warnings = [];

        $seenKeys = [];
        $localCheckIns = array_values(array_filter($localCheckIns, function ($local) use (&$seenKeys) {
            $scanId = $local['scan_id'] ?? null;
            $key = ($scanId !== null && $scanId !== '')
                ? 'scan:' . $scanId
                : 'ticket:' . $local['ticket_id'];
            if (isset($seenKeys[$key])) {
                return false;
            }
            $seenKeys[$key] = true;
            return true;
        }));

        $ticketIds = array_values(array_unique(array_map(fn ($local) => $local['ticket_id'], $localCheckIns)));

        $serverNow = now();
        $clockSkewTolerance = 10;

        $pendingEntries = [];
        DB::transaction(function () use ($ticketIds, $localCheckIns, $eventId, $event, $user, $serverNow, $clockSkewTolerance, &$results, &$synced, &$conflicts, &$warnings, &$pendingEntries) {
        $pendingEntries = [];
        $claimedTicketIds = [];
        $tickets = Ticket::whereIn('id', $ticketIds)->orderBy('id')->lockForUpdate()->get()->keyBy('id');
        $fraudTicketIds = FraudEvent::whereIn('ticket_id', $ticketIds)
            ->whereIn('status', ['flagged', 'auto_blocked'])
            ->pluck('ticket_id')
            ->all();

        foreach ($localCheckIns as $local) {
            $ticket = $tickets->get($local['ticket_id']);

            if (!$ticket || $ticket->event_id != $eventId) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'not_found'];
                $conflicts++;
                continue;
            }

            if (!$ticket->event) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'not_found'];
                $conflicts++;
                continue;
            }

            if (!$this->checkInPolicy->canAccessEvent($user, $ticket->event)) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'forbidden'];
                $conflicts++;
                continue;
            }

            if ($ticket->status === 'void') {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'conflict', 'message' => 'Ticket is void'];
                $conflicts++;
                continue;
            }

            $hasFraud = in_array($ticket->id, $fraudTicketIds, true);

            if ($hasFraud) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'conflict', 'message' => 'Ticket blocked due to fraud'];
                $conflicts++;
                continue;
            }

            $scanId = $local['scan_id'] ?? null;
            $scanId = ($scanId === '' ? null : $scanId);
            $localCheckedInAt = \Carbon\Carbon::parse($local['checked_in_at']);

            if ($localCheckedInAt->greaterThan($serverNow->copy()->addMinutes($clockSkewTolerance))) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'conflict', 'message' => 'Future check-in time rejected'];
                $conflicts++;
                continue;
            }

            if ($event->start_datetime && $localCheckedInAt->lt($event->start_datetime)) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'conflict', 'message' => 'Check-in time before event start'];
                $conflicts++;
                continue;
            }

            if (isset($claimedTicketIds[$ticket->id])) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'conflict', 'message' => 'Ticket already claimed in this sync batch'];
                $conflicts++;
                continue;
            }

            if ($scanId !== null && $ticket->device_scan_id !== null && hash_equals((string) $ticket->device_scan_id, (string) $scanId)
                && ($ticket->checked_in || $ticket->status === 'checked_in')) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'synced', 'message' => 'Already synced (idempotent)', 'scan_id' => $scanId];
                $synced++;
                continue;
            }

            // Legacy clients without scan_id: a retry of the same offline
            // scan by the same staff user carries the identical device
            // timestamp stored on the first sync — treat it as idempotent
            // instead of a conflict so flaky connections can safely retry.
            if ($scanId === null && $ticket->device_checked_in_at !== null
                && $ticket->device_checked_in_at->equalTo($localCheckedInAt)
                && (string) $ticket->checked_in_by === (string) $user->id
                && ($ticket->checked_in || $ticket->status === 'checked_in')) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'synced', 'message' => 'Already synced (idempotent)'];
                $synced++;
                continue;
            }

            if ($ticket->checked_in && $ticket->checked_in_at) {
                $results[] = [
                    'ticket_id' => $local['ticket_id'],
                    'status' => 'conflict',
                    'server_checked_in_at' => $ticket->checked_in_at->toDateTimeString(),
                ];
                $conflicts++;
                continue;
            }

            if ($ticket->status === 'checked_in' || $ticket->checked_in) {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'synced', 'message' => 'Already checked in'];
                $synced++;
                continue;
            }

            if ($ticket->status !== 'valid') {
                $results[] = ['ticket_id' => $local['ticket_id'], 'status' => 'conflict', 'message' => 'Ticket is not valid'];
                $conflicts++;
                continue;
            }

            $claimedTicketIds[$ticket->id] = true;
            $pendingEntries[] = [
                'ticket_id' => $ticket->id,
                'device_checked_in_at' => $localCheckedInAt,
                'scan_id' => $scanId,
            ];
            $pendingResult = ['ticket_id' => $local['ticket_id'], 'status' => 'pending'];
            if ($scanId !== null) {
                $pendingResult['scan_id'] = $scanId;
            }
            $results[] = $pendingResult;
        }

        if (!empty($pendingEntries)) {
            {
                foreach ($pendingEntries as $pendingEntry) {
                    Ticket::where('id', $pendingEntry['ticket_id'])->update([
                        'status' => 'checked_in',
                        'checked_in' => true,
                        'checked_in_at' => $serverNow,
                        'device_checked_in_at' => $pendingEntry['device_checked_in_at'],
                        'device_scan_id' => $pendingEntry['scan_id'],
                        'checked_in_by' => $user->id,
                        'sync_status' => 'synced',
                    ]);
                }

                $pendingIds = array_column($pendingEntries, 'ticket_id');
                DB::table('tickets')->whereIn('id', $pendingIds)->increment('qr_code_scanned_count');

                $auditLogs = array_map(fn ($entry) => [
                    'id' => (string) Str::uuid(),
                    'action' => 'offline_sync_check_in',
                    'target_type' => 'ticket',
                    'target_id' => $entry['ticket_id'],
                    'user_id' => $user->id,
                    'metadata' => json_encode(\App\Support\AuditSanitizer::sanitizeJsonField([
                        'method' => 'offline_sync',
                        'server_authoritative_timestamp' => $serverNow->toDateTimeString(),
                        'device_checked_in_at' => $entry['device_checked_in_at']->toDateTimeString(),
                        'device_scan_id' => $entry['scan_id'],
                    ])),
                    'ip_address' => request()->ip(),
                    'created_at' => $serverNow,
                    'updated_at' => $serverNow,
                ], $pendingEntries);
                \App\Models\AuditLog::insert($auditLogs);
            }
        }
        });

        foreach ($results as $idx => $result) {
            if ($result['status'] === 'pending') {
                $syncedResult = ['ticket_id' => $result['ticket_id'], 'status' => 'synced'];
                if (isset($result['scan_id'])) {
                    $syncedResult['scan_id'] = $result['scan_id'];
                }
                $results[$idx] = $syncedResult;
                $synced++;
            }
        }

        $serverCheckIns = Ticket::where('event_id', $eventId)
            ->where('status', 'checked_in')
            ->orderBy('checked_in_at', 'desc')
            ->limit(100)
            ->get()
            ->map(fn ($t) => [
                'ticket_id' => $t->id,
                'checked_in_at' => $t->checked_in_at?->toDateTimeString(),
            ]);

        return response()->json([
            'data' => [
                'synced' => $synced,
                'conflicts' => $conflicts,
                'results' => $results,
                'server_check_ins' => $serverCheckIns,
                'server_time' => $serverNow->toDateTimeString(),
                'clock_skew_tolerance_minutes' => $clockSkewTolerance,
            ],
        ]);
    }
}

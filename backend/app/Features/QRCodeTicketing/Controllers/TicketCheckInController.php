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
            'qr_code_data' => ['nullable', 'string', 'max:8192'],
            'event_id' => ['nullable', 'integer', 'min:1'],
        ]);

        // Shared check-in service (fraud hold incl. order-level,
        // ended, conditional duplicate guard, audit). The route
        // segment may be a UUID or a human TCK- code, any case.
        $service = app(\App\Features\CheckIn\Services\CheckInService::class);
        $resolved = $service->resolveTicket($ticketId);
        if (!$resolved) {
            return response()->json(['message' => 'Ticket not found.'], 404);
        }

        // When qr_code_data is supplied it must be a genuine,
        // current QR for THIS ticket (PRD: check-in calls the
        // verify logic). Previously it was accepted and ignored,
        // so a forged/superseded scan still checked in by ID.
        // Omitting it remains the manual-by-ID path.
        if (!empty($validated['qr_code_data'])) {
            $qrError = $this->validateQrForTicket($validated['qr_code_data'], $resolved);
            if ($qrError !== null) {
                return response()->json([
                    'success' => false,
                    'message' => $qrError,
                    'reason' => 'invalid_qr',
                ], 422);
            }
        }

        try {
            $result = $service->checkIn($resolved, $user, [
                'selected_event_id' => $request->input('event_id'),
                'method' => 'api',
            ]);
        } catch (\Throwable $e) {
            Log::error('Check-in failed: ' . $e->getMessage());
            return response()->json(['message' => 'Check-in failed. Please try again.'], 500);
        }

        $ticket = $result['ticket'] ?? $resolved;
        if ($result['outcome'] === 'duplicate') {
            // Best-effort audit: never 500 after the write landed
            // (a lost one-time secret cannot be re-shown).
            try {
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
            } catch (\Throwable $auditError) {
                \Illuminate\Support\Facades\Log::warning('audit log failed', ['error' => $auditError->getMessage()]);
            }
        }

        $outcome = match ($result['outcome']) {
            'checked_in' => ['status' => 200, 'body' => [
                'success' => true,
                'message' => 'Check-in processed successfully.',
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
                'checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                'is_duplicate' => true,
            ]],
            'fraud_held' => ['status' => 403, 'body' => [
                'success' => false,
                'message' => 'Ticket blocked due to fraud investigation.',
                'reason' => 'fraud_flagged',
            ]],
            'event_mismatch' => ['status' => 422, 'body' => [
                'success' => false,
                'message' => 'Ticket does not belong to the selected event.',
                'reason' => 'event_mismatch',
            ]],
            'event_ended' => ['status' => 422, 'body' => [
                'success' => false,
                'message' => 'This event has ended.',
                'reason' => 'event_ended',
            ]],
            'forbidden' => ['status' => 403, 'body' => ['message' => 'You are not authorized to check in tickets for this event.']],
            'not_found' => ['status' => 404, 'body' => ['message' => 'Ticket not found.']],
            default => ['status' => 422, 'body' => [
                'success' => false,
                'message' => 'Ticket is not valid for check-in.',
                'reason' => $ticket->status === 'void' ? 'ticket_voided' : 'invalid_status',
            ]],
        };

        return response()->json($outcome['body'], $outcome['status']);
    }

    /** Null when the QR payload is authentic and current for the ticket. */
    private function validateQrForTicket(string $qrCodeData, Ticket $ticket): ?string
    {
        try {
            $payload = \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::decrypt($qrCodeData);
            if (!$payload || !isset($payload['ticket_id'], $payload['signature'])) {
                return 'Invalid QR code.';
            }
            $signature = (string) $payload['signature'];
            unset($payload['signature']);
            if (!\App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::verifySignature($payload, $signature)) {
                return 'Invalid QR code.';
            }
        } catch (\Throwable) {
            return 'Invalid QR code.';
        }
        if ((string) $payload['ticket_id'] !== (string) $ticket->id) {
            return 'QR code does not match this ticket.';
        }
        if (isset($payload['event_id']) && (string) $payload['event_id'] !== (string) $ticket->event_id) {
            return 'QR code does not match this ticket.';
        }
        if ($ticket->qr_nonce && isset($payload['nonce'])
            && !hash_equals((string) $ticket->qr_nonce, (string) $payload['nonce'])) {
            return 'QR code has been superseded. Please scan the latest QR code.';
        }
        if ($ticket->isQrExpired()) {
            return 'QR code expired';
        }
        if ($ticket->qr_revoked_at && now()->gt($ticket->qr_revoked_at)) {
            return 'QR code has been revoked.';
        }

        return null;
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
            'fraud_event_id' => ['nullable', 'string', 'uuid'],
        ]);

        $outcome = null;

        try {
            // Autocommit (Neon pooler 25P02 shape): conditional
            // claim on the read status replaces transaction+lock.
            \App\Support\AbortedConnectionGuard::clear('ticket.void', (string) $user->id);
            (function () use ($ticketId, $user, $validated, &$outcome) {
                $resolvedVoid = Ticket::resolveByCode($ticketId);
                $ticket = $resolvedVoid
                    ? Ticket::with(['event', 'order'])->find($resolvedVoid->id)
                    : null;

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

                // Refunded/purged tickets already restored capacity;
                // voiding them would decrement sold_count a second
                // time and erase the refund/purge record.
                if (in_array($ticket->status, ['refunded', 'purged'], true)) {
                    $outcome = ['status' => 422, 'body' => [
                        'success' => false,
                        'message' => 'A ' . $ticket->status . ' ticket cannot be voided.',
                        'reason' => 'invalid_status',
                    ]];
                    return;
                }

                $oldStatus = $ticket->status;

                $claimed = Ticket::whereKey($ticket->id)
                    ->where('status', $oldStatus)
                    ->update([
                        'status' => 'void',
                        'refund_status' => 'voided',
                        'qr_nonce' => null,
                    ]);
                if ($claimed !== 1) {
                    $outcome = ['status' => 200, 'body' => ['message' => 'Ticket is already void.']];
                    return;
                }
                $ticket->forceFill(['status' => 'void', 'refund_status' => 'voided', 'qr_nonce' => null]);

                if ($ticket->ticket_tier_id) {
                    TicketTier::whereKey($ticket->ticket_tier_id)
                        ->where('sold_count', '>', 0)
                        ->decrement('sold_count');
                }

                if (!empty($validated['fraud_event_id']) && Str::isUuid($validated['fraud_event_id'])) {
                    FraudEvent::where('id', $validated['fraud_event_id'])
                        ->where('ticket_id', $ticket->id)
                        ->update(['status' => 'rejected']);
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

                // Best-effort audit: never 500 after the write landed
                // (a lost one-time secret cannot be re-shown).
                try {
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
                } catch (\Throwable $auditError) {
                    \Illuminate\Support\Facades\Log::warning('audit log failed', ['error' => $auditError->getMessage()]);
                }

                $outcome = ['status' => 200, 'body' => [
                    'success' => true,
                    'message' => 'Ticket has been voided.',
                    'data' => [
                        'ticket_id' => $ticket->id,
                        'status' => 'void',
                        'reason' => $validated['reason'],
                    ],
                ]];
            })();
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
            'event_id' => ['required', 'integer', 'min:1'],
            'last_sync_at' => ['nullable', 'date'],
            'lastSyncAt' => ['nullable', 'date'],
            'lastSync' => ['nullable', 'date'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:500'],
        ]);

        $eventId = $validated['event_id'];
        $lastSyncAt = $validated['last_sync_at'] ?? $validated['lastSyncAt'] ?? $validated['lastSync'] ?? null;

        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::find($eventId) : null;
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
                    'attendee_email' => \App\Features\Delivery\Controllers\DeliveryController::maskRecipient($t->attendee_email),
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
     * SQL aggregates via CheckInAnalyticsController (previously loaded
     * every checked-in ticket row into PHP). Owner or admin only.
     */
    public function checkInAnalytics(Request $request, string $eventId)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::withTrashed()->find($eventId) : null;
        if (!$event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        if (!$user->hasRole('admin')) {
            if (!$event->organizer || (string) $event->organizer->user_id !== (string) $user->id) {
                return response()->json(['message' => 'You are not authorized to view analytics for this event.'], 403);
            }
        }

        [$startUtc, $endExclusiveUtc, $timezone] = CheckInAnalyticsController::parseRange($request);
        $data = CheckInAnalyticsController::aggregate($event, $startUtc, $endExclusiveUtc, $timezone);
        $data['event_id'] = $eventId;

        return response()->json(['data' => $data]);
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
            'event_id' => ['required', 'integer', 'min:1'],
            // Audit #100: 'max:500', not the malformed ['max' => 500]
            // which enforced no maximum at all.
            'per_page' => ['nullable', 'integer', 'min:1', 'max:500'],
        ]);

        $eventId = $validated['event_id'];
        $perPage = max(1, min(500, (int) ($validated['per_page'] ?? 100)));

        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::find($eventId) : null;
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
                    'attendee_email' => \App\Features\Delivery\Controllers\DeliveryController::maskRecipient($t->attendee_email),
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
            'event_id' => ['required', 'integer', 'min:1'],
            'ticket_ids' => ['required', 'array', 'max:100'],
            'ticket_ids.*' => ['required', 'string', 'max:100'],
        ]);

        $eventId = $validated['event_id'];
        $ticketIds = $validated['ticket_ids'];

        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::find($eventId) : null;
        if (!$event) {
            return response()->json(['message' => 'Event not found.'], 404);
        }

        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['message' => 'You are not authorized to check in tickets for this event.'], 403);
        }

        $results = [];

        // Deduplicate ticket IDs to avoid double-processing
        $uniqueTicketIds = array_values(array_unique($ticketIds));

        // Every ticket goes through the shared check-in service:
        // fraud hold (ticket or order), selected-event match,
        // ended, conditional duplicate guard, audit per ticket.
        // IDs may be UUIDs or human codes in any case.
        $service = app(\App\Features\CheckIn\Services\CheckInService::class);
        foreach ($ticketIds as $tid) {
            $resolved = $service->resolveTicket((string) $tid);
            if (!$resolved) {
                $results[] = ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket not found'];
                continue;
            }

            $result = $service->checkIn($resolved, $user, [
                'selected_event_id' => $eventId,
                'method' => 'bulk_api',
                'audit_action' => 'bulk_check_in',
            ]);

            $results[] = match ($result['outcome']) {
                'checked_in' => ['ticket_id' => $tid, 'success' => true, 'message' => 'Checked in'],
                'duplicate' => ['ticket_id' => $tid, 'success' => true, 'message' => 'Already checked in'],
                'event_mismatch' => ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket does not belong to this event'],
                'fraud_held' => ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket blocked due to fraud investigation'],
                'event_ended' => ['ticket_id' => $tid, 'success' => false, 'message' => 'This event has ended'],
                'forbidden' => ['ticket_id' => $tid, 'success' => false, 'message' => 'You are not authorized to check in tickets for this event'],
                'not_found' => ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket not found'],
                default => ['ticket_id' => $tid, 'success' => false, 'message' => 'Ticket is not valid'],
            };
        }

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
            'event_id' => ['required', 'integer', 'min:1'],
            'qr_code_data' => ['nullable', 'string', 'max:8192'],
            'ticket_id' => ['nullable', 'string', 'max:100'],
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

        $ticket = Ticket::resolveByCode((string) $resolvedTicketId, ['event']);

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

        $isDuplicate = $ticket->isCheckedIn();
        $previousCheckInAt = $isDuplicate ? $ticket->checked_in_at : null;
        $previousCheckInBy = $isDuplicate ? $ticket->checked_in_by : null;

        // Check fraud events
        $fraudHeld = $ticket->fraudHeld();
        $eventMismatch = (string) $ticket->event_id !== (string) $eventId;
        $riskLevel = ($fraudHeld || $eventMismatch) ? 'high' : ($isDuplicate ? 'medium' : 'low');

        return response()->json([
            'data' => [
                'ticket_id' => $resolvedTicketId,
                'is_duplicate' => $isDuplicate,
                'previous_check_in_at' => $previousCheckInAt?->toDateTimeString(),
                'previous_check_in_by' => $previousCheckInBy,
                'risk_level' => $riskLevel,
                'fraud_held' => $fraudHeld,
                'event_mismatch' => $eventMismatch,
                'message' => $eventMismatch
                    ? 'Ticket does not belong to the selected event.'
                    : ($fraudHeld
                        ? 'Ticket blocked due to fraud investigation.'
                        : ($isDuplicate
                            ? 'Ticket was already checked in at ' . ($previousCheckInAt?->toDateTimeString() ?? 'unknown')
                            : 'Ticket is valid for check-in.')),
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
        if ($request->has('local_check_ins') && is_array($localCheckInsInput)) {
            foreach ($localCheckInsInput as $idx => $entry) {
                if (is_array($entry)) {
                    $scanId = $entry['scan_id'] ?? $entry['client_scan_id'] ?? $entry['device_scan_id'] ?? null;
                    $localCheckInsInput[$idx]['scan_id'] = ($scanId === '' ? null : $scanId);
                }
            }
            $request->merge(['local_check_ins' => $localCheckInsInput]);
        }

        $validated = $request->validate([
            'event_id' => ['required', 'integer', 'min:1'],
            'local_check_ins' => ['present', 'array', 'max:500'],
            'local_check_ins.*.ticket_id' => ['required', 'string', 'max:100'],
            'local_check_ins.*.checked_in_at' => ['required', 'date'],
            'local_check_ins.*.scan_id' => ['nullable', 'string', 'max:64'],
            'last_sync_at' => ['nullable', 'date'],
        ]);

        $eventId = $validated['event_id'];
        $localCheckIns = $validated['local_check_ins'] ?? [];

        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::find($eventId) : null;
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

        // Shared check-in service per entry: fraud hold, event
        // match, ended judged at device scan time, conditional
        // duplicate guard, check_ins + audit. Server time remains
        // the stored checked_in_at; device time is preserved in
        // device_checked_in_at.
        $service = app(\App\Features\CheckIn\Services\CheckInService::class);
        foreach ($localCheckIns as $local) {
            $scanId = $local['scan_id'] ?? null;
            $scanId = ($scanId === '' ? null : $scanId);
            $localCheckedInAt = \Carbon\Carbon::parse($local['checked_in_at']);
            $entry = ['ticket_id' => $local['ticket_id']];
            if ($scanId !== null) {
                $entry['scan_id'] = $scanId;
            }

            if ($localCheckedInAt->greaterThan($serverNow->copy()->addMinutes($clockSkewTolerance))) {
                $results[] = $entry + ['status' => 'conflict', 'message' => 'Future check-in time rejected'];
                $conflicts++;
                continue;
            }

            // Bounded sync window (#62): offline scans must sync
            // within 72h after the event ends; later submissions are
            // not credible attendance records.
            $syncDeadline = ($event->end_datetime ?? $event->start_datetime)?->copy()->addHours(72);
            if ($syncDeadline && $serverNow->greaterThan($syncDeadline)) {
                $results[] = $entry + ['status' => 'conflict', 'message' => 'Offline sync window has expired'];
                $conflicts++;
                continue;
            }

            if ($event->start_datetime && $localCheckedInAt->lt($event->start_datetime)) {
                $results[] = $entry + ['status' => 'conflict', 'message' => 'Check-in time before event start'];
                $conflicts++;
                continue;
            }

            $resolved = $service->resolveTicket((string) $local['ticket_id']);
            if (!$resolved) {
                $results[] = $entry + ['status' => 'not_found'];
                $conflicts++;
                continue;
            }

            $result = $service->checkIn($resolved, $user, [
                'selected_event_id' => $eventId,
                'scanned_at' => $localCheckedInAt,
                'checked_in_at' => $serverNow,
                'device_checked_in_at' => $localCheckedInAt,
                'device_scan_id' => $scanId,
                'method' => 'offline_sync',
                'audit_action' => 'offline_sync_check_in',
            ]);
            $ticket = $result['ticket'] ?? $resolved;

            switch ($result['outcome']) {
                case 'checked_in':
                    $results[] = $entry + ['status' => 'synced'];
                    $synced++;
                    break;
                case 'duplicate':
                    // Idempotent replay of the same scan (same scan_id,
                    // or legacy same device timestamp by same staff).
                    $idempotent = ($scanId !== null && $ticket->device_scan_id !== null
                            && hash_equals((string) $ticket->device_scan_id, (string) $scanId))
                        || ($scanId === null && $ticket->device_checked_in_at !== null
                            && $ticket->device_checked_in_at->equalTo($localCheckedInAt)
                            && (string) $ticket->checked_in_by === (string) $user->id);
                    if ($idempotent) {
                        $results[] = $entry + ['status' => 'synced', 'message' => 'Already synced (idempotent)'];
                        $synced++;
                    } else {
                        $results[] = $entry + [
                            'status' => 'conflict',
                            'server_checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                        ];
                        $conflicts++;
                    }
                    break;
                case 'fraud_held':
                    $results[] = $entry + ['status' => 'conflict', 'message' => 'Ticket blocked due to fraud'];
                    $conflicts++;
                    break;
                case 'event_ended':
                    $results[] = $entry + ['status' => 'conflict', 'message' => 'Event has ended'];
                    $conflicts++;
                    break;
                case 'forbidden':
                    $results[] = $entry + ['status' => 'forbidden'];
                    $conflicts++;
                    break;
                case 'event_mismatch':
                case 'not_found':
                    $results[] = $entry + ['status' => 'not_found'];
                    $conflicts++;
                    break;
                default:
                    $results[] = $entry + [
                        'status' => 'conflict',
                        'message' => $ticket->status === 'void' ? 'Ticket is void' : 'Ticket is not valid',
                    ];
                    $conflicts++;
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

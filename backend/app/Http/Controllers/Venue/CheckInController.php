<?php

namespace App\Http\Controllers\Venue;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use App\Features\Checkout\Models\Ticket;
use App\Features\CheckIn\Models\CheckIn;
use App\Features\CheckIn\Policies\CheckInPolicy;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Crypt;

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
     * Store a client-submitted or synchronized check-in scan.
     * Enforces client_mutation_id idempotency and broadcasts to event.{id}.stats channels.
     *
     * POST /api/venue/check-in
     */
    public function store(Request $request)
    {
        $this->authorizeVenueStaff($request->user());

        $validated = $request->validate([
            'ticket_code' => ['required', 'string', 'max:8192'],
            'event_id' => ['required'],
            'scanned_at' => ['required', 'date'],
            'client_mutation_id' => ['required', 'string'],
        ]);

        $ticketCode = $validated['ticket_code'];
        $eventId = $validated['event_id'];
        $scannedAt = $validated['scanned_at'];
        $clientMutationId = $validated['client_mutation_id'];

        $ticketId = null;
        $decryptedSuccess = false;

        // Signed QR payloads are verified cryptographically; a manual
        // human code (TCK-/TKT-, any case) resolves through the shared
        // check-in service instead of being rejected outright.
        // Current QRs are v2: payloads (QRCodeEncryptionService);
        // the Laravel Crypt shape below is the legacy format.
        $signedTicket = app(\App\Features\CheckIn\Services\CheckInService::class)
            ->resolveSignedQrPayload($ticketCode);
        if ($signedTicket) {
            $ticketId = $signedTicket->id;
            $decryptedSuccess = true;
        } elseif (str_starts_with($ticketCode, 'v2:')) {
            return response()->json([
                'success' => false,
                'message' => 'Invalid ticket code. A valid signed QR code is required.',
            ], 422);
        } elseif (str_starts_with($ticketCode, 'ey') || strlen($ticketCode) > 60) {
            try {
                $decryptedRaw = Crypt::decryptString($ticketCode);
                $payload = json_decode($decryptedRaw, true);

                if ($payload && isset($payload['ticket_id'])) {
                    $ticketId = $payload['ticket_id'];
                    $payloadEventId = $payload['event_id'] ?? $eventId;

                    $expectedSignature = hash_hmac('sha256', "{$payloadEventId}-{$ticketId}", config('app.key'));
                    if (hash_equals($expectedSignature, $payload['signature'] ?? '')) {
                        $decryptedSuccess = true;
                    } else {
                        return response()->json([
                            'success' => false,
                            'message' => 'QR Code signature mismatch. Counterfeit attempt suspected.',
                        ], 403);
                    }
                }
            } catch (\Illuminate\Contracts\Encryption\DecryptException $e) {
                Log::warning("Decryption failed for scanned ticket. Rejecting scan: " . $e->getMessage());
            } catch (\Exception $e) {
                Log::error("QR validation general exception: " . $e->getMessage());
            }

            if (!$decryptedSuccess || !$ticketId) {
                return response()->json([
                    'success' => false,
                    'message' => 'Invalid ticket code. A valid signed QR code is required.',
                ], 422);
            }
        } else {
            $resolved = app(\App\Features\CheckIn\Services\CheckInService::class)->resolveTicket($ticketCode);
            if (!$resolved) {
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket not found or invalid.',
                ], 404);
            }
            $ticketId = $resolved->id;
        }

        // Idempotency, scoped to (actor, event, ticket): a replay
        // of THIS actor's mutation for THIS ticket/event returns
        // the original result. The same mutation id from another
        // actor is invisible here (previously a global lookup
        // returned another tenant's check-in as a false success
        // and leaked its ticket id); reuse by this actor for a
        // different ticket/event is a 409 conflict, never success.
        $existingCheckIn = CheckIn::where('client_mutation_id', $clientMutationId)
            ->where('scanned_by', $request->user()->id)
            ->first();
        if ($existingCheckIn) {
            $sameScope = (string) $existingCheckIn->ticket_id === (string) $ticketId
                && (! isset($existingCheckIn->event_id)
                    || (string) $existingCheckIn->event_id === (string) $eventId);
            if (! $sameScope) {
                return response()->json([
                    'success' => false,
                    'message' => 'client_mutation_id was already used for a different check-in.',
                    'reason' => 'idempotency_conflict',
                ], 409);
            }
            Log::info("Idempotent check-in detected for client_mutation_id: {$clientMutationId}");
            return response()->json([
                'success' => true,
                'message' => 'Check-in already processed (idempotent duplicate).',
                'id' => $existingCheckIn->id,
                'ticket_id' => $existingCheckIn->ticket_id,
                'is_duplicate' => true,
            ]);
        }

        // Shared gates: fraud hold, selected-event match, ended,
        // conditional duplicate guard, check_ins + audit rows.
        $outcome = app(\App\Features\CheckIn\Services\CheckInService::class)->checkIn(
            (string) $ticketId,
            $request->user(),
            [
                'selected_event_id' => $eventId,
                'scanned_at' => $scannedAt,
                'client_mutation_id' => $clientMutationId,
                'method' => $decryptedSuccess ? 'venue_qr' : 'venue_manual_code',
            ]
        );

        $ticket = $outcome['ticket'];
        switch ($outcome['outcome']) {
            case 'checked_in':
                break;
            case 'not_found':
                return response()->json(['success' => false, 'message' => 'Ticket not found or invalid.'], 404);
            case 'forbidden':
                return response()->json(['success' => false, 'message' => 'You are not authorized to check in tickets for this event.'], 403);
            case 'duplicate':
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket already checked in.',
                    'ticket_id' => $ticket?->id,
                    'checked_in_at' => $ticket?->checked_in_at,
                    'is_duplicate' => true,
                    'reason' => 'already_checked_in',
                ], 422);
            case 'fraud_held':
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket blocked due to fraud investigation.',
                    'ticket_id' => $ticket?->id,
                    'reason' => 'fraud_held',
                ], 403);
            case 'event_mismatch':
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket does not belong to the selected event.',
                    'ticket_id' => $ticket?->id,
                    'reason' => 'event_mismatch',
                ], 422);
            case 'event_ended':
                return response()->json([
                    'success' => false,
                    'message' => 'This event has ended.',
                    'ticket_id' => $ticket?->id,
                    'reason' => 'event_ended',
                ], 422);
            default:
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket cannot be checked in.',
                    'ticket_id' => $ticket?->id,
                    'reason' => 'invalid_status',
                ], 422);
        }

        $checkIn = $outcome['check_in'];

        // 7. Real-time Broadcasting grouped under specific event.{id}.stats channels
        try {
            $pusherKey = config('broadcasting.connections.pusher.key');
            $pusherSecret = config('broadcasting.connections.pusher.secret');
            $pusherAppId = config('broadcasting.connections.pusher.app_id');
            $pusherCluster = config('broadcasting.connections.pusher.options.cluster', 'mt1');

            if ($pusherKey && $pusherSecret && $pusherAppId) {
                $options = [
                    'cluster' => $pusherCluster,
                    'useTLS' => true,
                ];

                $pusher = new \Pusher\Pusher(
                    $pusherKey,
                    $pusherSecret,
                    $pusherAppId,
                    $options
                );

                // Fetch current statistics for the specific event
                $totalTickets = Ticket::where('event_id', $eventId)->count();
                $processedTickets = Ticket::where('event_id', $eventId)->where('checked_in', true)->count();

                $statsPayload = [
                    'stats' => [
                        'total' => $totalTickets,
                        'processed' => $processedTickets,
                        'last_scanned_at' => now()->toIso8601String(),
                    ],
                    'event_id' => $eventId,
                ];

                // Publish update to the authorized private check-in channel
                $channelName = "private-event.{$eventId}.checkin"; // authorized in routes/channels.php; never public stats
                $pusher->trigger($channelName, 'CheckInProcessed', $statsPayload);
                Log::info("Broadcasted check-in stats successfully to {$channelName}");
            }
        } catch (\Exception $broadcastException) {
            Log::warning("Pusher stats broadcast skipped or failed: " . $broadcastException->getMessage());
        }

        return response()->json([
            'success' => true,
            'message' => 'Check-in processed successfully.',
            'id' => $checkIn->id,
            'ticket_id' => $ticket->id,
            'checked_in_at' => $checkIn->checked_in_at,
        ]);
    }
}

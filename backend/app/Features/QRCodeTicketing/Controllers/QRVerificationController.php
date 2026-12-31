<?php

namespace App\Features\QRCodeTicketing\Controllers;

use App\Features\Checkout\Models\Ticket;
use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\Log;
use App\Features\CheckIn\Policies\CheckInPolicy;

class QRVerificationController extends Controller
{
    public function __construct(private readonly CheckInPolicy $checkInPolicy)
    {
    }

    private function auditVerification(string $action, $targetId, $user, array $metadata): void
    {
        try {
            \App\Models\AuditLog::create([
                'action' => $action,
                'target_type' => Ticket::class,
                'target_id' => $targetId,
                'user_id' => $user->id,
                'metadata' => $metadata,
                'ip_address' => request()->ip(),
            ]);
        } catch (\Throwable $e) {
            Log::warning('QR verification audit log failed: ' . $e->getMessage());
        }
    }

    /**
     * Decrypt and verify an incoming ticket QR code payload.
     * Requires the caller to be authenticated (auth:sanctum) and to be a
     * venue staff member (admin, organizer, or venue_staff) who may access
     * the event in the
     * decrypted QR payload.
     *
     * POST /api/venue/check-in/qr
     *
     * @throws 401  Unauthenticated
     * @throws 403  Not a venue staff member OR event in QR payload is not owned by this user
     * @throws 422  Malformed payload
     * @throws 400  Decryption failed (corrupt or forged payload)
     */
    public function verify(Request $request)
    {
        // 1. Authenticate — auth:sanctum middleware already ran on the route
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        // 2. Authorize venue staff role
        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff may verify QR codes.');
        }

        $validated = $request->validate([
            'encrypted_payload' => ['required', 'string', 'max:8192'],
            'event_id' => ['nullable', 'integer', 'min:1'],
        ]);

        try {
            // 3. Decrypt the payload using dedicated encryption service
            $payload = \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::decrypt($validated['encrypted_payload']);

            if (!$payload || !isset($payload['ticket_id']) || !isset($payload['event_id'])) {
                return response()->json([
                    'success' => false,
                    'message' => 'Invalid QR payload format.',
                ], 422);
            }

            // 4. Verify HMAC signature to protect against tampering
            $signature = $payload['signature'] ?? '';
            unset($payload['signature']);
            if (!\App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::verifySignature($payload, $signature)) {
                if (isset($payload['ticket_id'])) {
                    $this->auditVerification('qr_verification_failed', $payload['ticket_id'], $user, [
                        'event_id' => $payload['event_id'] ?? null,
                        'reason' => 'signature_mismatch',
                        'method' => 'venue_staff',
                    ]);
                }
                return response()->json([
                    'success' => false,
                    'message' => 'QR Code signature mismatch. Counterfeit attempt suspected.',
                ], 403);
            }

            // 5. Verify nonce to prevent replay attacks
            $ticket = \Illuminate\Support\Str::isUuid((string) $payload['ticket_id']) ? \App\Features\Checkout\Models\Ticket::with(['event', 'ticketTier'])->find($payload['ticket_id']) : null;
            if (!$ticket) {
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket not found.',
                ], 404);
            }

            // Defense-in-depth: verify event_id in payload matches ticket's event
            if ((string) $payload['event_id'] !== (string) $ticket->event_id) {
                return response()->json([
                    'success' => false,
                    'message' => 'QR code event mismatch.',
                ], 403);
            }

            // Selected-event enforcement: a scan at the wrong door
            // is rejected even though the QR itself is authentic.
            if (!empty($validated['event_id']) && (string) $validated['event_id'] !== (string) $ticket->event_id) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'selected_event_id' => (string) $validated['event_id'],
                    'reason' => 'event_mismatch',
                    'method' => 'venue_staff',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket does not belong to the selected event.',
                    'reason' => 'event_mismatch',
                ], 422);
            }

            if (!$ticket->event || !$this->checkInPolicy->canAccessEvent($user, $ticket->event)) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'reason' => 'event_not_accessible',
                    'method' => 'venue_staff',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'You are not authorized to verify tickets for this event.',
                ], 403);
            }

            if ($ticket->isVoid()) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'reason' => 'ticket_void',
                    'method' => 'venue_staff',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'This ticket is invalid',
                ], 403);
            }

            if ($ticket->isCheckedIn()) {
                $this->auditVerification('qr_verified', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'nonce' => $payload['nonce'] ?? null,
                    'method' => 'venue_staff',
                    'outcome' => 'already_checked_in',
                ]);
                return response()->json([
                    'success' => true,
                    'message' => 'Already checked in at ' . ($ticket->checked_in_at ? $ticket->checked_in_at->format('H:i') : 'unknown'),
                    'data' => [
                        'ticket_id' => $payload['ticket_id'],
                        'ticket_reference' => $ticket->ticket_id,
                        'status' => 'checked_in',
                        'checked_in' => true,
                        'checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                        'attendee_name' => $ticket->attendee_name,
                        'tier_name' => $ticket->ticketTier?->name,
                        'event_title' => $ticket->event?->title,
                    ],
                ]);
            }

            // Status allowlist (audit 2026-12-30 #15/#16): only a
            // valid ticket verifies as valid. Refunded/cancelled/
            // purged/pending tickets previously fell through to the
            // success response with hardcoded status 'valid'.
            if ($ticket->status !== 'valid') {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'reason' => 'invalid_status',
                    'status' => $ticket->status,
                    'method' => 'venue_staff',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'This ticket is not valid for entry.',
                    'reason' => 'invalid_status',
                    'data' => ['ticket_id' => $ticket->id, 'status' => $ticket->status],
                ], 403);
            }

            if ($ticket->isQrExpired()) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'reason' => 'expired',
                    'method' => 'venue_staff',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'QR code expired'
                ], 410);
            }

            // Check for fraud flags
            $hasFraud = $ticket->fraudHeld();

            if ($hasFraud) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'reason' => 'fraud_flagged',
                    'method' => 'venue_staff',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket blocked due to fraud investigation.',
                ], 403);
            }

            if ($ticket->eventEnded()) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'reason' => 'event_ended',
                    'method' => 'venue_staff',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'This event has ended.',
                    'reason' => 'event_ended',
                    'data' => ['ticket_id' => $ticket->id, 'status' => 'ended'],
                ], 422);
            }

            if ($ticket->qr_nonce && isset($payload['nonce']) && !hash_equals((string) $ticket->qr_nonce, (string) $payload['nonce'])) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $payload['event_id'],
                    'reason' => 'superseded',
                    'method' => 'venue_staff',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'QR code has been superseded. Please scan the latest QR code.',
                ], 403);
            }

            // Check if QR code has been manually revoked
            $revokedAt = $ticket->qr_revoked_at;
            if ($revokedAt && now()->gt($revokedAt)) {
                return response()->json([
                    'success' => false,
                    'message' => 'QR code has been revoked.',
                ], 410);
            }

            // At this point the ticket is decrypted, verified authentic,
            // and the venue staff is authorized to handle it.
            $nonce = $payload['nonce'] ?? null;
            \App\Models\AuditLog::create([
                'action' => 'qr_verified',
                'target_type' => \App\Features\Checkout\Models\Ticket::class,
                'target_id' => $payload['ticket_id'],
                'user_id' => $user->id,
                'metadata' => [
                    'event_id' => $payload['event_id'],
                    'nonce' => $nonce,
                    'method' => 'venue_staff',
                ],
                'ip_address' => request()->ip(),
            ]);

            return response()->json([
                'success' => true,
                'message' => 'Ticket decrypted and verified successfully.',
                'data' => [
                    'ticket_id' => $payload['ticket_id'],
                    'ticket_reference' => $ticket->ticket_id,
                    'event_id' => $payload['event_id'],
                    'event_title' => $ticket->event?->title,
                    'attendee_name' => $ticket->attendee_name,
                    'tier_name' => $ticket->ticketTier?->name,
                    'status' => $ticket->status,
                    'generated_at' => $payload['generated_at'] ?? null,
                    'verified_at' => now()->toIso8601String(),
                ],
            ]);
        } catch (\Exception $e) {
            Log::error('QR Verification General Failure: ' . $e->getMessage());
            return response()->json([
                'success' => false,
                'message' => 'Internal validation failure.',
                'error' => config('app.debug') ? $e->getMessage() : null,
            ], 500);
        }
    }

    /**
     * Verify a QR code payload for the ticket owner (user-facing).
     *
     * POST /api/tickets/verify-qr
     */
    public function verifyForUser(Request $request)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }

        $validated = $request->validate([
            'qr_code_data' => ['required', 'string', 'max:8192'],
        ]);

        try {
            $payload = \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::decrypt($validated['qr_code_data']);

            if (!$payload || !isset($payload['ticket_id'])) {
                return response()->json([
                    'success' => false,
                    'message' => 'Invalid QR payload format.',
                ], 422);
            }

            // Verify HMAC signature
            $signature = $payload['signature'] ?? '';
            unset($payload['signature']);
            if (!\App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::verifySignature($payload, $signature)) {
                if (isset($payload['ticket_id'])) {
                    $this->auditVerification('qr_verification_failed', $payload['ticket_id'], $user, [
                        'event_id' => $payload['event_id'] ?? null,
                        'reason' => 'signature_mismatch',
                        'method' => 'user',
                    ]);
                }
                return response()->json([
                    'success' => false,
                    'message' => 'QR Code signature mismatch.',
                ], 403);
            }

            $ticket = \Illuminate\Support\Str::isUuid((string) $payload['ticket_id']) ? Ticket::with(['event', 'ticketTier'])->find($payload['ticket_id']) : null;

            if (!$ticket) {
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket not found.',
                ], 404);
            }

            // Defense-in-depth: verify event_id in payload matches ticket's event
            if (isset($payload['event_id']) && (string) $payload['event_id'] !== (string) $ticket->event_id) {
                return response()->json([
                    'success' => false,
                    'message' => 'QR code event mismatch.',
                ], 403);
            }

            // Ownership check — only the ticket owner can verify their own QR
            if ((string) $ticket->user_id !== (string) $user->id && !$user->hasRole('admin')) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $ticket->event_id,
                    'reason' => 'not_owner',
                    'method' => 'user',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'You do not have access to this ticket.',
                ], 403);
            }

            // Check expiry
            if ($ticket->qr_code_expires_at && now()->gt($ticket->qr_code_expires_at)) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $ticket->event_id,
                    'reason' => 'expired',
                    'method' => 'user',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'QR code expired'
                ], 410);
            }

            // Check if already checked in
            if ($ticket->checked_in || $ticket->status === 'checked_in') {
                $this->auditVerification('qr_verified', $ticket->id, $user, [
                    'event_id' => $ticket->event_id,
                    'nonce' => $payload['nonce'] ?? null,
                    'method' => 'user',
                    'outcome' => 'already_checked_in',
                ]);
                $checkedInAt = $ticket->checked_in_at;
                return response()->json([
                    'success' => true,
                    'message' => 'Already checked in at ' . ($checkedInAt ? $checkedInAt->format('H:i') : 'unknown'),
                    'data' => [
                        'ticket_id' => $ticket->id,
                        'ticket_reference' => $ticket->ticket_id,
                        'status' => 'checked_in',
                        'checked_in' => true,
                        'checked_in_at' => $checkedInAt?->toDateTimeString(),
                    ],
                ]);
            }

            // Status allowlist (audit 2026-12-30 #15/#16): void,
            // refunded, cancelled, purged, pending — anything not
            // valid (checked_in handled above) is not verified.
            if ($ticket->status !== 'valid') {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $ticket->event_id,
                    'reason' => $ticket->status === 'void' ? 'ticket_void' : 'invalid_status',
                    'status' => $ticket->status,
                    'method' => 'user',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'This ticket is invalid',
                    'reason' => 'invalid_status',
                    'data' => ['ticket_id' => $ticket->id, 'status' => $ticket->status],
                ], 403);
            }

            // Check for fraud flags
            $hasFraud = $ticket->fraudHeld();

            if ($hasFraud) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $ticket->event_id,
                    'reason' => 'fraud_flagged',
                    'method' => 'user',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'Ticket blocked due to fraud investigation.',
                ], 403);
            }

            if ($ticket->qr_nonce && isset($payload['nonce']) && !hash_equals((string) $ticket->qr_nonce, (string) $payload['nonce'])) {
                $this->auditVerification('qr_verification_failed', $ticket->id, $user, [
                    'event_id' => $ticket->event_id,
                    'reason' => 'superseded',
                    'method' => 'user',
                ]);
                return response()->json([
                    'success' => false,
                    'message' => 'QR code has been superseded. Please scan the latest QR code.',
                ], 403);
            }

            $nonce = $payload['nonce'] ?? null;
            \App\Models\AuditLog::create([
                'action' => 'qr_verified',
                'target_type' => Ticket::class,
                'target_id' => $ticket->id,
                'user_id' => $user->id,
                'metadata' => [
                    'event_id' => $ticket->event_id,
                    'nonce' => $nonce,
                    'method' => 'user',
                ],
                'ip_address' => request()->ip(),
            ]);

            return response()->json([
                'success' => true,
                'message' => 'QR code verified successfully.',
                'data' => [
                    'ticket_id' => $ticket->id,
                    'ticket_reference' => $ticket->ticket_id,
                    'status' => $ticket->status,
                    'event_name' => $ticket->event->title ?? null,
                    'event_start' => $ticket->event->start_datetime?->toDateTimeString(),
                    'tier_name' => $ticket->ticketTier->name ?? null,
                    'checked_in' => (bool) $ticket->checked_in,
                    'checked_in_at' => $ticket->checked_in_at?->toDateTimeString(),
                ],
            ]);
        } catch (\Exception $e) {
            Log::error('QR Verification General Failure: ' . $e->getMessage());
            return response()->json([
                'success' => false,
                'message' => 'Internal validation failure.',
                'error' => config('app.debug') ? $e->getMessage() : null,
            ], 500);
        }
    }
}

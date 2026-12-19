<?php

namespace App\Features\QRCodeTicketing\Controllers;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Log;

class QRGenerationController extends Controller
{
    /**
     * Generate an encrypted QR Code for a given ticket.
     * 
     * POST /api/organizer/events/{event}/tickets/{ticket}/qr
     */
    public function generate(Request $request, $eventId, $ticketId)
    {
        $user = $request->user();

        // Only the event's owning organizer (or an admin) may mint signed QR codes.
        $event = \App\Support\IdGuard::isBigintId($eventId) ? \App\Models\Event::with('organizer')->find($eventId) : null;
        if (!$event) {
            return response()->json([
                'success' => false,
                'message' => 'Event not found.',
            ], 404);
        }

        $ownsEvent = $event->organizer
            && (string) $event->organizer->user_id === (string) $user->id;
        if (!$ownsEvent && !$user->hasRole('admin')) {
            return response()->json([
                'success' => false,
                'message' => 'You are not authorized to generate QR codes for this event.',
            ], 403);
        }

        // The ticket must belong to the event being claimed.
        $ticket = \App\Support\IdGuard::isUuid($ticketId)
            ? \App\Features\Checkout\Models\Ticket::where('id', $ticketId)
                ->where('event_id', $event->id)
                ->first()
            : null;
        if (!$ticket) {
            return response()->json([
                'success' => false,
                'message' => 'Ticket not found for this event.',
            ], 404);
        }

        try {
            $meta = app(\App\Features\QRCodeTicketing\Services\QRCodeService::class)->generateForTicketWithMeta($ticket);
            $encryptedPayload = $meta['encrypted_payload'];

            $ticket->update([
                'qr_code_data' => $encryptedPayload,
                'qr_nonce' => $meta['nonce'],
                'qr_code_generated_at' => now(),
                'qr_code_expires_at' => now()->addDays((int) env('QR_CODE_EXPIRY_DAYS', 30)),
            ]);

            $qrSvg = \App\Support\QrImage::png($encryptedPayload);

            // In real app, write QR image to disk/storage
            $filename = "qr-codes/ticket_{$ticketId}.png";
            Storage::disk('public')->put($filename, $qrSvg);
            $qrUrl = Storage::disk('public')->url($filename);

            // Return response
            return response()->json([
                'success' => true,
                'message' => 'QR Code generated and encrypted successfully.',
                'data' => [
                    'ticket_id' => $ticketId,
                    'event_id' => $eventId,
                    'encrypted_payload' => $encryptedPayload,
                    'qr_code_url' => $qrUrl,
                    'qr_svg_raw' => base64_encode($qrSvg),
                ],
            ]);
        } catch (\Exception $e) {
            Log::error('QR Code Generation Failed: ' . $e->getMessage());
            return response()->json([
                'success' => false,
                'message' => 'Failed to generate secure QR Code.',
                'error' => $e->getMessage(),
            ], 500);
        }
    }
}


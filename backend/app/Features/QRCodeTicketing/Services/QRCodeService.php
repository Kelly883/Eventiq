<?php

namespace App\Features\QRCodeTicketing\Services;

use App\Features\Checkout\Models\Ticket;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\Log;

/**
 * Reusable QR generation logic, extracted so both ticket-issuance-on-
 * webhook (this file's consumer) and QRGenerationController's on-demand
 * regeneration endpoint use the same encryption/signature approach.
 * NOTE: QRGenerationController itself wasn't refactored to call this (it
 * already worked; kept the change scope smaller) - the crypto logic here
 * mirrors it but isn't literally shared code between the two yet.
 */
class QRCodeService
{
    public function generateForTicket(Ticket $ticket): string
    {
        return $this->generateForTicketWithMeta($ticket)['encrypted_payload'];
    }

    public function generateForTicketWithMeta(Ticket $ticket): array
    {
        $nonce = bin2hex(random_bytes(32));
        $payload = [
            'ticket_id' => $ticket->id,
            'event_id' => $ticket->event_id,
            'nonce' => $nonce,
            'scanned_count' => 0,
            'generated_at' => now()->toIso8601String(),
        ];
        $payload['signature'] = \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::sign($payload);

        $encryptedPayload = \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::encrypt($payload);

        try {
            $qrSvg = \App\Support\QrImage::svg($encryptedPayload);

            // Never persist bearer QR images to a public disk; render on
            // demand behind owner auth. $qrSvg computed to validate render.
            unset($qrSvg);
        } catch (\Throwable $e) {
            // Don't block ticket issuance on QR image rendering - the
            // encrypted payload (stored below) is what actually matters
            // for check-in; the SVG is a display convenience.
            Log::error('QRCodeService: SVG generation failed for ticket ' . $ticket->id . ': ' . $e->getMessage());
        }

        return ['encrypted_payload' => $encryptedPayload, 'nonce' => $nonce];
    }
}

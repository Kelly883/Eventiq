<?php

namespace App\Features\OfflineSync\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Flat offline ticket (protocol v2). Event/tier data is normalized
 * into sibling events[]/tiers[] arrays — not repeated per ticket.
 *
 * Leakage policy: no attendee email, no payment intent/gateway ids,
 * no staff ids, no QR secret/nonce, and NO raw QR payload: the QR
 * is a bearer credential, so the device only receives its SHA-256
 * hash and matches a scanned payload by hashing it locally.
 * Attendee name is kept for door identity checks. Null-safe for
 * missing/soft-deleted relations.
 */
class OfflineTicketResource extends JsonResource
{
    public function toArray($request): array
    {
        $ticket = $this->resource;
        $event = $ticket->relationLoaded('event') ? $ticket->event : null;
        $tier = $ticket->relationLoaded('ticketTier') ? $ticket->ticketTier : null;
        $order = $ticket->relationLoaded('order') ? $ticket->order : null;

        // Honest pricePaid: order-item unit price when available.
        $unitPrice = null;
        if ($order && $order->relationLoaded('items')) {
            $unitPrice = $order->items
                ->firstWhere('ticket_tier_id', $ticket->ticket_tier_id)
                ?->unit_price;
        }

        return [
            'id' => (string) $ticket->id,
            // IndexedDB index mirrors (by_ticket_code/by_event_id/by_updated_at).
            // Raw QR payload is never synced (bearer credential);
            // qrCodeHash below is the offline matching key.
            'ticket_code' => null,
            'event_id' => (string) $ticket->event_id,
            'updated_at' => $ticket->updated_at?->toIso8601String(),
            'eventId' => (string) $ticket->event_id,
            'ticketTierId' => $ticket->ticket_tier_id !== null ? (string) $ticket->ticket_tier_id : null,
            'qrCodeData' => null,
            'qrCodeHash' => $ticket->qr_code_data ? hash('sha256', (string) $ticket->qr_code_data) : null,
            'qrCodeHashAlgorithm' => 'sha256',
            'orderId' => $ticket->order_id !== null ? (string) $ticket->order_id : null,
            // Human order reference, not the gateway payment intent.
            'orderNumber' => $ticket->ticket_id ?? null,
            'orderDate' => $order?->created_at?->toIso8601String(),
            'attendeeName' => $ticket->attendee_name ?? null,
            'status' => $ticket->status ?? 'valid',
            'refundStatus' => $ticket->refund_status ?? null,
            'checkedInAt' => $ticket->checked_in_at?->toIso8601String(),
            // Fraud hold (blocking fraud event on ticket or order):
            // the offline scanner must refuse admission for held rows.
            'fraudHeld' => $ticket->fraudHeld(),
            'qrCodeExpiresAt' => $ticket->qr_code_expires_at?->toIso8601String(),
            'qrCodeScannedCount' => (int) ($ticket->qr_code_scanned_count ?? 0),
            'lastQrScanAt' => $ticket->last_qr_scan_at?->toIso8601String(),
            'pricePaid' => $unitPrice !== null
                ? number_format((float) $unitPrice, 2, '.', '')
                : ($tier?->price !== null ? number_format((float) $tier->price, 2, '.', '') : null),
            'currency' => $tier?->currency ?? $event?->currency ?? $order?->currency ?? 'NGN',
            'paymentStatus' => $order?->status ?? null,
            'barcodeType' => 'qr',
            'updatedAt' => $ticket->updated_at?->toIso8601String(),
            // Cache guidance: do not trust this row past validUntil
            // without a resync (event end + grace, capped by max age).
            'validUntil' => $this->validUntil($event),
        ];
    }

    private function validUntil($event): ?string
    {
        $maxAgeHours = (int) config('offline_sync.max_cache_age_hours', 24);
        $cap = now()->addHours($maxAgeHours);

        $eventEnd = $event?->end_datetime ?? $event?->start_datetime;
        if ($eventEnd !== null) {
            $grace = $eventEnd->copy()->addHours(6);
            return ($grace->lessThan($cap) ? $grace : $cap)->toIso8601String();
        }

        return $cap->toIso8601String();
    }
}

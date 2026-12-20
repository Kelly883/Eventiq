<?php

namespace App\Features\CheckIn\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class TicketResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        $ticket = $this->resource;
        // Fraud-held tickets: flag for staff, never expose a usable QR
        // payload on search/scan surfaces (PRD 177/178).
        $fraudHeld = method_exists($ticket, 'fraudHeld') ? $ticket->fraudHeld() : false;

        return [
            'id' => $ticket->id,
            'eventId' => $ticket->event_id,
            'eventTitle' => $ticket->relationLoaded('event') ? $ticket->event?->title : null,
            'orderId' => $ticket->order_id,
            'ticketTierId' => $ticket->ticket_tier_id,
            'ticketId' => $ticket->ticket_id,
            'attendeeName' => $ticket->attendee_name,
            'attendeeEmail' => \App\Features\Delivery\Controllers\DeliveryController::maskRecipient($ticket->attendee_email),
            'tier' => $ticket->tier ?? ($ticket->relationLoaded('ticketTier') ? $ticket->ticketTier?->name : null),
            'tierName' => $ticket->relationLoaded('ticketTier') ? $ticket->ticketTier?->name : ($ticket->tier ?? null),
            'qrCodeData' => null, // PRD 289: staff search/list never dumps usable QR payloads (manual check-in uses ticketId)
            'fraudHeld' => $fraudHeld,
            'fraud_held' => $fraudHeld,
            'status' => $fraudHeld ? 'fraud_flagged' : $ticket->status,
            'checkedInAt' => $ticket->checked_in_at,
            'checkedInBy' => $ticket->checked_in_by,
            'createdAt' => $ticket->created_at,
            'updatedAt' => $ticket->updated_at,
        ];
    }
}

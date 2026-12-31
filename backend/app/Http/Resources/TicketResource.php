<?php

namespace App\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Dashboard ticket shape (step 96). Callers should eager-load
 * event/ticketTier/deliveryEvents; relations are only read when
 * loaded (no lazy N+1), dates serialize as ISO strings, and
 * delivery fields derive from the latest delivery event.
 */
class TicketResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        $ticket = $this->resource;
        $event = $ticket->relationLoaded('event') ? $ticket->event : null;
        $tier = $ticket->relationLoaded('ticketTier') ? $ticket->ticketTier : null;

        return [
            'id' => $ticket->id,
            'eventId' => $ticket->event_id,
            'eventTitle' => $event?->title,
            'eventDate' => $event?->start_datetime?->toIso8601String(),
            'eventTimezone' => $event?->timezone ?? null,
            'eventVenue' => $event?->venue_name,
            'tierId' => $ticket->ticket_tier_id,
            'tierName' => $tier?->name ?? $ticket->tier,
            'qrCodeData' => $ticket->qr_code_data,
            'status' => $ticket->status,
            'deliveryStatus' => $ticket->delivery_status,
            'deliveryMethod' => $ticket->delivery_method,
            'deliveryTimestamp' => $ticket->delivery_timestamp,
            'orderId' => $ticket->order_id,
            'createdAt' => $ticket->created_at?->toIso8601String(),
            'updatedAt' => $ticket->updated_at?->toIso8601String(),
        ];
    }
}

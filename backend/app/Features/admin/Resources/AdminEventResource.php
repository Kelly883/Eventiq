<?php

namespace App\Features\admin\Resources;

use App\Models\Event;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Matches TS AdminEvent. Moderation fields + aggregates only — never the
 * raw model / nested organizer (which leaked payout subaccount codes).
 * Aggregates (tickets_sold, attendee_count, revenue) are selected by
 * AdminEventController as attributes.
 */
class AdminEventResource extends JsonResource
{
    public function toArray($request): array
    {
        /** @var Event $event */
        $event = $this->resource;

        return [
            'id' => (int) $event->id,
            'title' => $event->title,
            'organizerId' => $event->organizer_id !== null ? (int) $event->organizer_id : null,
            'organizerName' => $event->relationLoaded('organizer')
                ? ($event->organizer?->displayName ?? $event->organizer?->business_name ?? null)
                : null,
            'status' => $event->status,
            'category' => $event->category,
            'attendeeCount' => (int) ($event->attendee_count ?? 0),
            'ticketsSold' => (int) ($event->tickets_sold ?? 0),
            'revenue' => number_format((float) ($event->revenue ?? 0), 2, '.', ''),
            'revenueByCurrency' => $event->revenue_by_currency ?? [],
            'startDatetime' => $event->start_datetime?->toIso8601String(),
            'endDatetime' => $event->end_datetime?->toIso8601String(),
            'venueName' => $event->venue_name,
            'latitude' => $event->latitude !== null ? (string) $event->latitude : null,
            'longitude' => $event->longitude !== null ? (string) $event->longitude : null,
            'bannerImageUrl' => $event->banner_image_url,
            'capacity' => $event->capacity !== null ? (int) $event->capacity : null,
            'description' => $event->description,
            'createdAt' => $event->created_at?->toIso8601String(),
            'flagReason' => $event->flag_reason,
            'flagDate' => $event->flag_date?->toIso8601String(),
            'moderatedBy' => $event->moderated_by ? (string) $event->moderated_by : null,
            'moderatedAt' => $event->moderated_at?->toIso8601String(),
            'moderationReason' => $event->moderation_reason,
        ];
    }
}

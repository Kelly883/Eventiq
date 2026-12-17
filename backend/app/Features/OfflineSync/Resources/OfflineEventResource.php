<?php

namespace App\Features\OfflineSync\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

/** Normalized event for the offline cache (protocol v2). */
class OfflineEventResource extends JsonResource
{
    public function toArray($request): array
    {
        $event = $this->resource;
        $organizer = $event->relationLoaded('organizer') ? $event->organizer : null;

        return [
            'id' => (string) $event->id,
            'name' => $event->title ?? null,
            'startDate' => $event->start_datetime?->toIso8601String(),
            'endDate' => $event->end_datetime?->toIso8601String(),
            'timezone' => $event->timezone ?? null,
            'venueName' => $event->venue_name ?? null,
            'venueAddress' => $event->venue_address ?? null,
            'latitude' => $event->latitude !== null ? (string) $event->latitude : null,
            'longitude' => $event->longitude !== null ? (string) $event->longitude : null,
            'organizerName' => $organizer?->displayName ?? null,
            'imageUrl' => $event->banner_image_url ?? null,
            'status' => $event->status ?? null,
            'currency' => $event->currency ?? 'NGN',
            // Derived check-in window (no doors-open column exists):
            // opens 2h before start, closes at event end (+6h grace
            // handled by ticket validUntil).
            'checkInOpensAt' => $event->start_datetime?->copy()->subHours(2)->toIso8601String(),
            'checkInClosesAt' => $event->end_datetime?->toIso8601String(),
            'updatedAt' => $event->updated_at?->toIso8601String(),
        ];
    }
}

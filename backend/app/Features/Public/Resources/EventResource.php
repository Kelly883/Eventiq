<?php

namespace App\Features\Public\Resources;

use App\Http\Resources\EventPublicResource;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Features public-API event shape. Same privacy rules as the canonical
 * EventPublicResource: only publicly visible tiers (published, active,
 * not hidden) and a private organizer minimized to nulls. Previously
 * this dumped every loaded tier (draft names/prices included) and the
 * organizer's name/avatar regardless of isPublic.
 */
class EventResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        $event = $this->resource;
        $tiers = ($event->relationLoaded('ticketTiers') ? $event->ticketTiers : collect())
            ->filter(fn ($tier) => $tier->status === 'published'
                && $tier->is_active
                && $tier->is_visible !== false)
            ->values();

        $totalSold = $tiers->sum('sold_count');
        $tierCapacity = $tiers->contains(fn ($tier) => $tier->quantity === null)
            ? null
            : $tiers->sum('quantity');
        $totalCapacity = $event->capacity ?? $tierCapacity;
        $ticketAvailability = $totalCapacity !== null
            ? max(0, $totalCapacity - $totalSold)
            : null;

        $availableTiers = $tiers->filter(fn ($tier) => $tier->isAvailable());
        $pricedTiers = $availableTiers->isNotEmpty() ? $availableTiers : $tiers;
        $cheapest = $pricedTiers->sortBy(fn ($tier) => $tier->getEffectivePrice())->first();
        $lowestPrice = $cheapest ? $cheapest->getEffectivePrice() : null;

        return [
            'id' => $event->id,
            'title' => $event->title,
            'slug' => $event->slug,
            'description' => $event->description,
            'start_datetime' => $event->start_datetime,
            'end_datetime' => $event->end_datetime,
            'start_date' => $event->start_datetime,
            'end_date' => $event->end_datetime,
            'timezone' => $event->timezone ?? null,
            'venue_name' => $event->venue_name,
            'venue_address' => $event->venue_address,
            'venue' => $event->venue_name,
            'location' => $event->venue_address,
            'category' => $event->category,
            'image_url' => $event->banner_image_url,
            'banner_image_url' => $event->banner_image_url,
            'capacity' => $event->capacity,
            'status' => $event->status,
            'is_public' => (bool) $event->is_public,
            'currency' => $cheapest?->currency ?? $event->currency ?? null,
            'ticket_price' => $lowestPrice,
            'min_price' => $lowestPrice,
            'is_free' => $lowestPrice !== null && (float) $lowestPrice === 0.0,
            'organizer' => $event->relationLoaded('organizer')
                ? EventPublicResource::organizerArray($event->organizer)
                : null,
            'ticket_tiers' => $tiers->map(fn ($tier) => EventPublicResource::tierArray($tier) + [
                'status' => $tier->status,
            ])->values(),
            'ticket_availability' => $ticketAvailability,
            'is_sold_out' => $ticketAvailability !== null && $ticketAvailability <= 0,
            // Page views are not tracked anywhere; report unavailable
            // instead of a fake zero popularity score.
            'popularity_score' => null,
            'popularity_available' => false,
        ];
    }
}

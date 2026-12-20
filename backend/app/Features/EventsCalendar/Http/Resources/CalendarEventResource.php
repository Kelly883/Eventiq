<?php

namespace App\Features\EventsCalendar\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * CalendarEventResource — public calendar event representation.
 *
 * min_price/max_price/currency/is_free are exact effective-price
 * figures set by EventCalendarService::applyExactPricing() (valid
 * windows only; currency from the cheapest visible tier, else the
 * event; is_free only when the effective price is genuinely 0).
 *
 * Organizer is limited to id/name/avatar (+ displayName/avatarUrl
 * aliases); calendar queries already restrict to public verified
 * organizers. Never expose paystack/flutterwave codes, commissionRate,
 * email, phone, etc.
 */
class CalendarEventResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        $resource = $this->resource;
        $minPrice = $resource->min_price !== null ? (float) $resource->min_price : null;

        return [
            'id' => $resource->id,
            'organizer_id' => $resource->organizer_id,
            'title' => $resource->title,
            'slug' => $resource->slug ?? null,
            'description' => $resource->description ?? null,
            'start_datetime' => $resource->start_datetime,
            'end_datetime' => $resource->end_datetime,
            'start_date' => $resource->start_datetime,
            'end_date' => $resource->end_datetime,
            'timezone' => $resource->timezone ?? null,
            'venue_name' => $resource->venue_name,
            'venue_address' => $resource->venue_address,
            'venue' => $resource->venue_name,
            'location' => $resource->venue_address,
            'banner_image_url' => $resource->banner_image_url ?? null,
            'bannerUrl' => $resource->banner_image_url ?? null,
            'image_url' => $resource->banner_image_url ?? null,
            // PRD step 146 field aliases.
            'startTime' => $resource->start_datetime,
            'endTime' => $resource->end_datetime,
            'startingPrice' => $minPrice,
            'ticketsAvailable' => (int) $resource->total_available,
            'ticketsSold' => (int) $resource->total_sold,
            'ticketTiers' => $resource->relationLoaded('ticketTiers')
                ? $resource->ticketTiers
                    ->filter(fn ($tier) => $tier->status === 'published' && $tier->is_active && $tier->is_visible !== false)
                    ->map(fn ($tier) => \App\Http\Resources\EventPublicResource::tierArray($tier))
                    ->values()->all()
                : [],
            'status' => $resource->status,
            'is_public' => (bool) ($resource->is_public ?? true),
            'category' => $resource->category,
            'capacity' => $resource->capacity,
            'total_available' => (int) $resource->total_available,
            'total_sold' => (int) $resource->total_sold,
            'min_price' => $minPrice,
            'max_price' => $resource->max_price !== null ? (float) $resource->max_price : null,
            'currency' => $resource->currency ?? null,
            'is_free' => (bool) ($resource->is_free ?? ($minPrice !== null && $minPrice === 0.0)),
            'popularity' => (int) $resource->popularity,
            'availability_status' => $this->computeAvailabilityStatus($resource),
            'organizer' => $resource->organizer ? [
                'id' => $resource->organizer->id,
                'name' => $resource->organizer->displayName,
                'avatar' => $resource->organizer->avatarUrl,
                'displayName' => $resource->organizer->displayName,
                'avatarUrl' => $resource->organizer->avatarUrl,
                'is_public' => (bool) $resource->organizer->isPublic,
                'isPublic' => (bool) $resource->organizer->isPublic,
                'brandingColors' => $resource->organizer->hideBrandingColors
                    ? null : $resource->organizer->brandingColors,
            ] : null,
        ];
    }

    private function computeAvailabilityStatus($resource): string
    {
        $totalAvailable = (int) ($resource->total_available ?? 0);
        $totalSold = (int) ($resource->total_sold ?? 0);
        $lowStockThreshold = (int) ($resource->low_stock_threshold ?? 10);

        // No inventory rows configured at all -> treat as unavailable.
        if ($totalAvailable === 0 && $totalSold === 0) {
            return 'unavailable';
        }

        if ($totalAvailable <= 0) {
            return 'sold_out';
        }

        if ($totalAvailable <= $lowStockThreshold) {
            return 'low_stock';
        }

        return 'available';
    }
}

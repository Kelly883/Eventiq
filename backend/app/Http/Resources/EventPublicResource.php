<?php

namespace App\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * Public (anonymous) event representation for browse + detail + related.
 *
 * Contract:
 *  - organizer is an object {id, name, avatar, is_public} (+ displayName/
 *    avatarUrl aliases). A private organizer (isPublic=false) is
 *    minimized to {id: null, name: null, avatar: null, is_public: false}
 *    -- their name/avatar never leak through a public event.
 *  - ticket_tiers contains only publicly visible tiers (published,
 *    active, not hidden), each with effective_price (valid pricing
 *    window > early-bird > base, same resolver checkout charges with),
 *    currency, remaining (null = unlimited), sold_out and purchase
 *    limits. Draft/deactivated tiers are excluded entirely and never
 *    influence ticket_price.
 *  - ticket_price/min_price is the lowest effective price among
 *    currently available tiers (falling back to the lowest visible tier
 *    when none is on sale right now, so a sold-out event doesn't render
 *    as "Free"); is_free is true only when that price is genuinely 0.
 *  - Legacy aliases (start_date/end_date, venue, location, image_url)
 *    are kept alongside the canonical field names.
 */
class EventPublicResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        $tiers = $this->whenLoaded('ticketTiers', fn () => $this->ticketTiers, collect())
            ->filter(fn ($tier) => $tier->status === 'published'
                && $tier->is_active
                && $tier->is_visible !== false)
            ->values();

        $availableTiers = $tiers->filter(fn ($tier) => $tier->isAvailable());

        $pricedTiers = $availableTiers->isNotEmpty() ? $availableTiers : $tiers;
        $cheapest = $pricedTiers->sortBy(fn ($tier) => $tier->getEffectivePrice())->first();
        $lowestPrice = $cheapest ? $cheapest->getEffectivePrice() : null;
        $highestPrice = $pricedTiers->isNotEmpty()
            ? $pricedTiers->max(fn ($tier) => $tier->getEffectivePrice())
            : null;

        $ticketsRemaining = null;
        if ($tiers->isNotEmpty() && ! $tiers->contains(fn ($tier) => $tier->quantity === null)) {
            $ticketsRemaining = $tiers->sum(fn ($tier) => $tier->available_count ?? 0);
        }

        return [
            'id' => $this->id,
            'title' => $this->title,
            'slug' => $this->slug,
            'description' => $this->description,
            'start_date' => $this->start_datetime,
            'end_date' => $this->end_datetime,
            'start_datetime' => $this->start_datetime,
            'end_datetime' => $this->end_datetime,
            'timezone' => $this->timezone ?? null,
            'venue' => $this->venue_name,
            'venue_name' => $this->venue_name,
            'venue_address' => $this->venue_address,
            'latitude' => $this->latitude !== null ? (float) $this->latitude : null,
            'longitude' => $this->longitude !== null ? (float) $this->longitude : null,
            'location' => $this->venue_address,
            'category' => $this->category,
            'image_url' => $this->banner_image_url,
            'banner_image_url' => $this->banner_image_url,
            'capacity' => $this->capacity,
            'status' => $this->status,
            'is_public' => (bool) $this->is_public,
            'currency' => $cheapest?->currency ?? $this->currency ?? null,
            'ticket_price' => $lowestPrice,
            'min_price' => $lowestPrice,
            'max_price' => $highestPrice,
            'is_free' => $lowestPrice !== null && (float) $lowestPrice === 0.0,
            'is_sold_out' => $ticketsRemaining !== null && $ticketsRemaining <= 0,
            'sold_out' => $ticketsRemaining !== null && $ticketsRemaining <= 0,
            'tickets_remaining' => $ticketsRemaining,
            'ticket_tiers' => $tiers->map(fn ($tier) => self::tierArray($tier))->values(),
            'organizer' => $this->whenLoaded('organizer', fn () => self::organizerArray($this->organizer)),
        ];
    }

    /**
     * Safe public tier shape shared by the public surfaces. Never
     * includes voucher_code or other organizer-only fields.
     */
    public static function tierArray($tier): array
    {
        $remaining = $tier->available_count;

        return [
            'id' => $tier->id,
            'name' => $tier->name,
            'description' => $tier->description ?? null,
            'price' => (float) $tier->price,
            'effective_price' => $tier->getEffectivePrice(),
            'currency' => $tier->currency ?? null,
            'is_active' => (bool) $tier->is_active,
            'is_available' => $tier->isAvailable(),
            'quantity' => $tier->quantity,
            'sold_count' => $tier->sold_count,
            'available_count' => $remaining,
            'remaining' => $remaining,
            'sold_out' => $remaining !== null && $remaining <= 0,
            'min_purchase' => $tier->min_purchase,
            'max_purchase' => $tier->max_purchase,
            'max_per_customer' => $tier->max_per_customer,
            'sales_start_date' => $tier->sales_start_date,
            'sales_end_date' => $tier->sales_end_date,
        ];
    }

    /**
     * Organizer shape honoring isPublic: private organizers are
     * minimized to nulls so name/avatar/id don't leak.
     */
    public static function organizerArray($organizer): ?array
    {
        if (! $organizer) {
            return null;
        }

        if (! $organizer->isPublic) {
            return [
                'id' => null,
                'name' => null,
                'avatar' => null,
                'displayName' => null,
                'avatarUrl' => null,
                'bio' => null,
                'brandingColors' => null,
                'socialLinks' => null,
                'is_public' => false,
                'isPublic' => false,
            ];
        }

        return [
            'id' => $organizer->id,
            'name' => $organizer->displayName,
            'avatar' => $organizer->avatarUrl,
            'displayName' => $organizer->displayName,
            'avatarUrl' => $organizer->avatarUrl,
            // PRD step 145 detail fields, honoring the organizer's
            // own hide toggles; contact details are never included.
            'bio' => $organizer->bio,
            'brandingColors' => $organizer->hideBrandingColors ? null : $organizer->brandingColors,
            'socialLinks' => $organizer->hideSocialLinks ? null : $organizer->socialLinks,
            'is_public' => true,
            'isPublic' => true,
        ];
    }
}

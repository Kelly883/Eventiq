<?php

namespace App\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class EventResource extends JsonResource
{
    /**
     * Explicit field allowlist (audit 2026-12-30 #22).
     *
     * This resource serves both the owning organizer's dashboard
     * and the delegated events:read API-key surface
     * (GET /api/v1/events). It previously serialized the whole
     * Event model via parent::toArray(), leaking moderation
     * internals (flag_reason/flag_date/moderated_by/moderated_at/
     * moderation_reason/status_before_flag) to a read-only
     * delegated key, and always rendered the organizer with the
     * PRIVATE shape (email, phone, paymentDefault,
     * commissionRate, notificationPreferences). Admin surfaces
     * that need moderation fields use AdminEventResource.
     */
    private const ALLOWED_FIELDS = [
        'id',
        'organizer_id',
        'user_id',
        'title',
        'slug',
        'description',
        'start_datetime',
        'end_datetime',
        'venue_name',
        'venue_address',
        'latitude',
        'longitude',
        'banner_image_url',
        'capacity',
        'status',
        'is_public',
        'category',
        'timezone',
        'currency',
        'version',
        'tickets_count',
        'created_at',
        'updated_at',
        'deleted_at',
    ];

    public function toArray(Request $request): array
    {
        $data = array_intersect_key(
            parent::toArray($request),
            array_flip(self::ALLOWED_FIELDS)
        );

        // Map DB status 'published' -> API 'live' for EventBrowsePage/CategoryBrowsePage which expect 'live'
        // Keep raw status as well for admin checks that expect 'published'
        $rawStatus = $this->status;
        $data['status'] = match ($rawStatus) {
            'published' => 'live',
            'archived' => 'past',
            default => $rawStatus,
        };
        $data['raw_status'] = $rawStatus;
        // is_public / isPublic compat for frontend (EventCreatePage sends isPublic, spec expects is_public)
        $data['is_public'] = $this->is_public ?? true;
        $data['isPublic'] = $this->is_public ?? true;

        // Aggregate from withSum('ticketTiers as tickets_sold', 'sold_count')
        // on list endpoints; absent (not zero-filled) elsewhere.
        if (array_key_exists('tickets_sold', $this->resource->getAttributes())) {
            $data['tickets_sold'] = (int) ($this->tickets_sold ?? 0);
        }

        $data['ticket_tiers'] = TicketTierResource::collection($this->whenLoaded('ticketTiers'));
        $data['organizer'] = $this->whenLoaded('organizer', function () use ($request) {
            // Private organizer shape only for the owning organizer
            // or an admin. A delegated API key (no authenticated
            // user, organizer in request attributes) and every
            // other caller get the public/minimized profile, which
            // honours isPublic/emailPublic/phonePublic.
            $user = $request->user();
            $ownerId = $this->organizer->user_id ?? $this->organizer->userId ?? null;
            $isOwner = $user && $ownerId !== null && (string) $user->id === (string) $ownerId;
            $isAdmin = $user && method_exists($user, 'isAdmin') && $user->isAdmin();

            return ($isOwner || $isAdmin)
                ? new OrganizerPrivateResource($this->organizer)
                : new OrganizerPublicResource($this->organizer);
        });
        // analyticsEventsMetric is not exposed: revenue/page-view/
        // conversion columns have no writer and reported fake zeros.
        // Sales figures come from the analytics endpoints (orders-based).
        unset($data['analytics_events_metric']);

        return $data;
    }
}

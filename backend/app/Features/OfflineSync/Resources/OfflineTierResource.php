<?php

namespace App\Features\OfflineSync\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

/** Normalized ticket tier for the offline cache (protocol v2). */
class OfflineTierResource extends JsonResource
{
    public function toArray($request): array
    {
        $tier = $this->resource;

        return [
            'id' => (string) $tier->id,
            'eventId' => (string) $tier->event_id,
            'name' => $tier->name ?? null,
            'price' => $tier->price !== null ? number_format((float) $tier->price, 2, '.', '') : null,
            'currency' => $tier->currency ?? 'NGN',
            'updatedAt' => $tier->updated_at?->toIso8601String(),
        ];
    }
}

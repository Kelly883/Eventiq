<?php

namespace App\Features\PushNotifications\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

/**
 * DeviceToken contract (mirrors frontend DeviceToken TS interface).
 * The raw token/hash/encrypted/secret are never exposed; deviceSecret
 * is added by the registration response only, once, at issuance.
 */
class PushNotificationDeviceResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => (string) $this->resource->id,
            'provider' => $this->resource->provider,
            'deviceType' => $this->resource->device_type,
            'offlineEnabled' => (bool) $this->resource->offline_enabled,
            'lastSyncAt' => $this->resource->last_sync_at?->toIso8601String(),
            'deviceName' => $this->resource->device_name,
            'model' => $this->resource->model,
            'appVersion' => $this->resource->app_version,
            'osVersion' => $this->resource->os_version,
            'locale' => $this->resource->locale,
            'timezone' => $this->resource->timezone,
            'createdAt' => $this->resource->created_at?->toIso8601String(),
            'updatedAt' => $this->resource->updated_at?->toIso8601String(),
        ];
    }
}

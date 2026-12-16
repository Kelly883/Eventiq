<?php

namespace App\Features\admin\Resources;

use App\Features\admin\Models\AdminSettings;
use Illuminate\Http\Resources\Json\JsonResource;

/** Matches TS AdminSettings. */
class AdminSettingResource extends JsonResource
{
    public function toArray($request): array
    {
        /** @var AdminSettings $setting */
        $setting = $this->resource;

        return [
            'id' => (string) $setting->id,
            'settingKey' => $setting->setting_key,
            'settingValue' => $setting->typedValue(),
            'valueType' => $setting->value_type ?: 'json',
            'description' => $setting->description,
            'category' => $setting->category,
            'isEditable' => (bool) $setting->is_editable,
            'lastModifiedBy' => $setting->last_modified_by ? (string) $setting->last_modified_by : null,
            'lastModifiedByName' => $setting->relationLoaded('lastModifiedBy')
                ? $setting->lastModifiedBy?->name
                : null,
            'lastModifiedAt' => $setting->last_modified_at?->toIso8601String(),
        ];
    }
}

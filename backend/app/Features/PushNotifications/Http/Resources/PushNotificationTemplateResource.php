<?php

namespace App\Features\PushNotifications\Http\Resources;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class PushNotificationTemplateResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        $t = $this->resource;

        return [
            'id' => $t->id,
            'name' => $t->name,
            'type' => $t->type,
            'title' => $t->title,
            'body' => $t->body,
            'variables' => $t->variables ?? [],
            'isActive' => (bool) $t->is_active,
            'is_active' => (bool) $t->is_active,
            'status' => $t->is_active ? 'active' : 'draft',
            'isSystemTemplate' => (bool) $t->is_system_template,
            'is_system_template' => (bool) $t->is_system_template,
            'priority' => $t->priority,
            'badge' => $t->badge,
            'sound' => $t->sound,
            'clickAction' => $t->click_action,
            'click_action' => $t->click_action,
            'collapseKey' => $t->collapse_key,
            'collapse_key' => $t->collapse_key,
            'createdAt' => $t->created_at,
            'updatedAt' => $t->updated_at,
        ];
    }
}

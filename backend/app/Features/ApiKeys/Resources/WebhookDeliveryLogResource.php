<?php

namespace App\Features\ApiKeys\Resources;

use Illuminate\Http\Resources\Json\JsonResource;

class WebhookDeliveryLogResource extends JsonResource
{
    public function toArray($request)
    {
        return [
            'id' => $this->id,
            'webhook_id' => $this->webhook_id,
            'event_id' => $this->event_id,
            'event' => $this->event,
            'attempt_number' => $this->attempt_number,
            'payload' => $this->payload,
            'status' => $this->status,
            'response_code' => $this->response_code,
            'response_body' => $this->response_body,
            'error_message' => $this->error_message,
            'duration_ms' => $this->duration_ms,
            'created_at' => $this->created_at,
        ];
    }
}

<?php

namespace Database\Factories;

use App\Models\Webhook;
use App\Models\WebhookDeliveryLog;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Str;

/** @extends Factory<WebhookDeliveryLog> */
class WebhookDeliveryLogFactory extends Factory
{
    protected $model = WebhookDeliveryLog::class;

    public function definition(): array
    {
        return [
            'webhook_id' => Webhook::factory(),
            'event_id' => (string) Str::uuid(),
            'event' => 'order.created',
            'attempt_number' => 1,
            'payload' => ['id' => (string) Str::uuid(), 'event' => 'order.created', 'data' => []],
            'status' => 'success',
            'response_code' => 200,
            'response_body' => 'ok',
            'error_message' => null,
            'duration_ms' => 42,
            'created_at' => now(),
        ];
    }

    public function failed(): static
    {
        return $this->state(fn () => ['status' => 'failed', 'response_code' => 500]);
    }
}

<?php

namespace Database\Factories;

use App\Models\Organizer;
use App\Models\Webhook;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<Webhook> */
class WebhookFactory extends Factory
{
    protected $model = Webhook::class;

    public function definition(): array
    {
        return [
            'organizer_id' => Organizer::factory(),
            // Public IP literal: passes SSRF validation without DNS.
            'url' => 'https://93.184.216.34/hooks/'.fake()->slug(),
            'description' => fake()->sentence(),
            'subscribed_events' => ['order.created'],
            'status' => 'active',
            'timeout_seconds' => 10,
            'retry_policy' => ['max_attempts' => 5, 'backoff_seconds' => 60, 'max_failures' => 10],
        ];
    }

    public function inactive(): static
    {
        return $this->state(fn () => ['status' => 'inactive']);
    }

    public function failed(): static
    {
        return $this->state(fn () => ['status' => 'failed']);
    }

    public function subscribedTo(array $events): static
    {
        return $this->state(fn () => ['subscribed_events' => $events]);
    }
}

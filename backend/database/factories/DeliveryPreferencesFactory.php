<?php

namespace Database\Factories;

use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<DeliveryPreferences>
 */
class DeliveryPreferencesFactory extends Factory
{
    protected $model = DeliveryPreferences::class;

    public function definition(): array
    {
        return [
            'user_id' => User::factory(),
            'push_notifications_enabled' => true,
            'push_order_confirmation' => true,
            'push_event_reminder' => true,
            'push_checkin_alert' => true,
            'push_promotional_offers' => false,
            'quiet_hours_start' => null,
            'quiet_hours_end' => null,
            'max_daily_notifications' => 10,
            'timezone' => 'UTC',
        ];
    }

    public function disabled(): static
    {
        return $this->state(fn () => [
            'push_notifications_enabled' => false,
        ]);
    }

    public function quietHours(string $start = '22:00', string $end = '07:00', string $timezone = 'UTC'): static
    {
        return $this->state(fn () => [
            'quiet_hours_start' => $start,
            'quiet_hours_end' => $end,
            'timezone' => $timezone,
        ]);
    }
}

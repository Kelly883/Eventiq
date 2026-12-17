<?php

namespace Database\Factories;

use App\Models\AccessibilityPreference;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<AccessibilityPreference>
 */
class AccessibilityPreferenceFactory extends Factory
{
    protected $model = AccessibilityPreference::class;

    public function definition(): array
    {
        return array_merge(AccessibilityPreference::DEFAULTS, [
            'user_id' => User::factory(),
        ]);
    }

    public function highContrast(): static
    {
        return $this->state(fn () => ['high_contrast' => true]);
    }

    public function reducedMotion(): static
    {
        return $this->state(fn () => ['motion_reduced' => true]);
    }

    public function largeText(int $fontSize = 20): static
    {
        return $this->state(fn () => ['font_size' => $fontSize]);
    }

    public function screenReaderOptimized(): static
    {
        return $this->state(fn () => ['screen_reader_optimized' => true]);
    }
}

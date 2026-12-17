<?php

namespace Database\Factories;

use App\Models\LanguagePreference;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<LanguagePreference>
 */
class LanguagePreferenceFactory extends Factory
{
    protected $model = LanguagePreference::class;

    public function definition(): array
    {
        return array_merge(LanguagePreference::DEFAULTS, [
            'user_id' => User::factory(),
        ]);
    }

    public function language(string $code): static
    {
        return $this->state(fn () => [
            'language' => LanguagePreference::normalizeLanguageCode($code),
            'rtl_enabled' => LanguagePreference::isRtlLanguageCode($code),
        ]);
    }

    public function rtl(string $code = 'ar'): static
    {
        return $this->language($code);
    }

    public function filipino(): static
    {
        return $this->language('fil');
    }
}

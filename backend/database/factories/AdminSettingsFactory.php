<?php

namespace Database\Factories;

use App\Features\admin\Enums\SettingCategory;
use App\Features\admin\Models\AdminSettings;
use Illuminate\Database\Eloquent\Factories\Factory;

/** @extends Factory<AdminSettings> */
class AdminSettingsFactory extends Factory
{
    protected $model = AdminSettings::class;

    public function definition(): array
    {
        return [
            'setting_key' => $this->faker->unique()->slug(2, false),
            'setting_value' => ['enabled' => true],
            'value_type' => 'json',
            'description' => $this->faker->sentence(),
            'category' => $this->faker->randomElement(array_column(SettingCategory::cases(), 'value')),
            'is_editable' => true,
        ];
    }
}

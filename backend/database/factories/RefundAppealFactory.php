<?php

namespace Database\Factories;

use App\Features\Refunds\Enums\RefundAppealStatusEnum;
use App\Features\Refunds\Models\RefundAppeal;
use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Database\Eloquent\Factories\Factory;

class RefundAppealFactory extends Factory
{
    protected $model = RefundAppeal::class;

    public function definition(): array
    {
        return [
            'refund_request_id' => RefundRequest::factory()->rejected(),
            'appeal_reason' => $this->faker->paragraph(),
            'status' => RefundAppealStatusEnum::PENDING->value,
        ];
    }

    public function configure(): static
    {
        return $this->afterMaking(function (RefundAppeal $appeal) {
            if (!$appeal->user_id && $appeal->refund_request_id) {
                $appeal->user_id = RefundRequest::find($appeal->refund_request_id)?->user_id;
            }
        });
    }
}

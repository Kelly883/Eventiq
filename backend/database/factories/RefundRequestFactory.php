<?php

namespace Database\Factories;

use App\Features\Checkout\Models\Ticket;
use App\Features\Refunds\Enums\RefundMethodEnum;
use App\Features\Refunds\Enums\RefundReasonEnum;
use App\Features\Refunds\Enums\RefundStatusEnum;
use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Str;

class RefundRequestFactory extends Factory
{
    protected $model = RefundRequest::class;

    public function definition(): array
    {
        $amount = $this->faker->randomFloat(2, 10, 500);

        return [
            'ticket_id' => Ticket::factory()->state(['status' => 'valid']),
            'original_amount' => $amount,
            'refund_amount' => $amount,
            'requested_amount' => $amount,
            'refund_percentage' => 100.00,
            'reason' => $this->faker->randomElement(RefundReasonEnum::cases())->value,
            'explanation' => $this->faker->paragraph(),
            'refund_method' => RefundMethodEnum::ORIGINAL_PAYMENT_METHOD->value,
            'status' => RefundStatusEnum::PENDING->value,
            'currency' => 'NGN',
            'reference_number' => 'REF-' . strtoupper(Str::random(10)),
            'expected_processing_days' => 3,
            'appeal_count' => 0,
            'processing_attempts' => 0,
        ];
    }

    public function configure(): static
    {
        return $this->afterMaking(function (RefundRequest $refund) {
            if ($refund->ticket_id && (!$refund->user_id || !$refund->order_id || !$refund->event_id)) {
                $ticket = Ticket::find($refund->ticket_id);
                if ($ticket) {
                    $refund->user_id ??= $ticket->user_id;
                    $refund->order_id ??= $ticket->order_id;
                    $refund->event_id ??= $ticket->event_id;
                }
            }
        });
    }

    public function rejected(): static
    {
        return $this->state(fn () => [
            'status' => RefundStatusEnum::REJECTED->value,
            'rejection_reason' => 'Not eligible',
            'reviewed_at' => now(),
        ]);
    }
}

<?php

namespace Database\Factories;

use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Models\Organizer;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<Payout>
 */
class PayoutFactory extends Factory
{
    protected $model = Payout::class;

    private static int $periodSequence = 0;

    public function definition(): array
    {
        // Distinct period per instance: one active payout per
        // organizer+period is a unique index.
        // Wrap the offset: an unbounded sequence pushes periods years into
        // the past in long suites, breaking date-range assertions.
        $offset = self::$periodSequence++ % 180;

        return [
            'organizer_id' => Organizer::factory(),
            'settlement_period_start_date' => now()->subDays(14 + $offset)->startOfDay(),
            'settlement_period_end_date' => now()->subDays(8 + $offset)->endOfDay(),
            'gross_revenue' => '10000.00',
            'refunds_deducted' => '0.00',
            'net_revenue' => '10000.00',
            'platform_commission_percentage' => '10.00',
            'platform_commission_amount' => '1000.00',
            'processing_fee_percentage' => '2.50',
            'processing_fee_amount' => '250.00',
            'tax_withholding_percentage' => '0.00',
            'tax_withholding_amount' => '0.00',
            'payout_amount' => '8750.00',
            'currency' => 'NGN',
            'payout_method' => 'bank_transfer',
            'status' => PayoutStatus::Pending,
        ];
    }

    public function pending(): self
    {
        return $this->state(['status' => PayoutStatus::Pending]);
    }

    public function calculated(): self
    {
        return $this->state(['status' => PayoutStatus::Calculated, 'calculated_at' => now()]);
    }

    public function approved(): self
    {
        return $this->state(['status' => PayoutStatus::Approved, 'approved_at' => now()]);
    }

    public function processing(): self
    {
        return $this->state(['status' => PayoutStatus::Processing, 'processing_started_at' => now()]);
    }

    public function completed(): self
    {
        return $this->state(['status' => PayoutStatus::Completed, 'completed_at' => now()]);
    }

    public function failed(): self
    {
        return $this->state(['status' => PayoutStatus::Failed, 'failure_reason' => 'Gateway error']);
    }

    public function cancelled(): self
    {
        return $this->state(['status' => PayoutStatus::Cancelled, 'cancelled_at' => now()]);
    }
}

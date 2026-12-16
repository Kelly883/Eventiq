<?php

namespace Database\Factories;

use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<PayoutCalculation>
 */
class PayoutCalculationFactory extends Factory
{
    protected $model = PayoutCalculation::class;

    public function definition(): array
    {
        return [
            'payout_id' => Payout::factory(),
            'organizer_id' => null,
            'settlement_period_start_date' => now()->subDays(14)->startOfDay(),
            'settlement_period_end_date' => now()->subDays(8)->endOfDay(),
            'event_ids' => [],
            'order_ids' => [],
            'refund_request_ids' => [],
            'total_order_count' => 0,
            'total_tickets_sold' => 0,
            'total_refunds_processed' => 0,
            'calculation_details' => [],
            'calculated_at' => now(),
            'calculated_by' => 'factory',
            'is_current' => true,
        ];
    }
}

<?php

namespace Database\Factories;

use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Payouts\Models\PayoutCalculationItem;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<PayoutCalculationItem>
 */
class PayoutCalculationItemFactory extends Factory
{
    protected $model = PayoutCalculationItem::class;

    public function definition(): array
    {
        return [
            'payout_calculation_id' => PayoutCalculation::factory(),
            'event_id' => null,
            'order_id' => null,
            'refund_request_id' => null,
            'gross_amount' => '10000.00',
            'commission_amount' => '1000.00',
            'processing_fee_amount' => '250.00',
            'tax_withholding_amount' => '0.00',
            'net_amount' => '8750.00',
            'item_details' => [],
        ];
    }
}

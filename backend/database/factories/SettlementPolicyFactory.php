<?php

namespace Database\Factories;

use App\Features\Payouts\Models\SettlementPolicy;
use Illuminate\Database\Eloquent\Factories\Factory;

/**
 * @extends Factory<SettlementPolicy>
 */
class SettlementPolicyFactory extends Factory
{
    protected $model = SettlementPolicy::class;

    public function definition(): array
    {
        return [
            'organizer_tier' => 'standard',
            'organizer_id' => null,
            'platform_commission_percentage' => '10.00',
            'processing_fee_percentage' => '2.50',
            'payout_frequency' => SettlementPolicy::FREQUENCY_WEEKLY,
            'minimum_payout_threshold' => '1000.00',
            'payout_hold_days' => 0,
            'requires_approval' => true,
            'auto_approve_threshold' => null,
            'max_retries' => 3,
            'retry_backoff_multiplier' => '2.000',
            'tax_withholding_percentage' => '0.00',
            'allowed_payout_methods' => ['bank_transfer', 'paystack', 'flutterwave'],
            'is_active' => true,
        ];
    }

    public function autoApprove(?string $threshold = null): self
    {
        return $this->state([
            'requires_approval' => $threshold !== null,
            'auto_approve_threshold' => $threshold,
        ]);
    }

    public function inactive(): self
    {
        return $this->state(['is_active' => false]);
    }
}

<?php

namespace Database\Seeders;

use App\Features\Payouts\Models\SettlementPolicy;
use Illuminate\Database\Seeder;

/**
 * Seeds the default (standard tier, platform-wide) settlement policy
 * idempotently:
 *   php artisan db:seed --class=SettlementPolicySeeder
 * Never overwrites an existing active standard policy. Defaults are
 * conservative: manual approval required (no auto-approve threshold),
 * weekly, 3-day hold. Tune percentages in Admin > Settlement policies
 * before the first live settlement run.
 */
class SettlementPolicySeeder extends Seeder
{
    public function run(): void
    {
        $existing = SettlementPolicy::query()
            ->whereNull('organizer_id')
            ->where('organizer_tier', 'standard')
            ->where('is_active', true)
            ->first();
        if ($existing) {
            return;
        }

        SettlementPolicy::create([
            'organizer_tier' => 'standard',
            'organizer_id' => null,
            'platform_commission_percentage' => '10.00',
            'processing_fee_percentage' => '1.50',
            'tax_withholding_percentage' => '0.00',
            'payout_frequency' => SettlementPolicy::FREQUENCY_WEEKLY,
            'minimum_payout_threshold' => '1000.00',
            'payout_hold_days' => 3,
            'requires_approval' => true,
            'auto_approve_threshold' => null,
            'max_retries' => 3,
            'retry_backoff_multiplier' => '2.000',
            'allowed_payout_methods' => ['paystack', 'flutterwave', 'bank_transfer'],
            'is_active' => true,
        ]);
    }
}

<?php

namespace App\Features\Payouts\Services;

use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\OrganizerBalance;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Support\Money;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Facades\Schema;

/**
 * One summary shape for organizer + admin (frontend SummaryCards):
 * owed = calculated + approved + pending + failed (still payable)
 * plus any negative carry balance; earned = owed + processing +
 * completed. All amounts also exposed as decimal strings.
 */
class PayoutSummaryService
{
    public function summarize(Builder $query, ?int $organizerId = null, string $currency = 'NGN'): array
    {
        $totals = Payout::totalsByStatus(clone $query);
        $get = fn (string $status) => $totals[$status]['total'] ?? '0.00';

        $pending = Money::add($get('pending'), $get('calculated'));
        $approved = $get('approved');
        $processing = $get('processing');
        $completed = $get('completed');
        $failed = $get('failed');

        $carry = '0.00';
        if (Schema::hasTable('organizer_balances')) {
            $carryQuery = OrganizerBalance::query()->where('currency', $currency);
            if ($organizerId !== null) {
                $carryQuery->where('organizer_id', $organizerId);
            }
            $carry = Money::normalize((string) $carryQuery->sum('balance'));
        }

        $owed = Money::add($pending, $approved, $failed, $carry);
        $earned = Money::add($owed, $processing, $completed);

        $next = (clone $query)
            ->whereIn('status', [PayoutStatus::Calculated->value, PayoutStatus::Approved->value, PayoutStatus::Pending->value])
            ->where('payout_amount', '>', 0)
            ->orderBy('created_at')->first();

        $counts = [];
        foreach (PayoutStatus::cases() as $status) {
            $counts[$status->value] = $totals[$status->value]['count'] ?? 0;
        }

        $platformFee = Money::normalize((string) (clone $query)
            ->where('status', PayoutStatus::Completed->value)
            ->sum('platform_commission_amount'));

        return [
            'currency' => $currency,
            'total_owed' => (float) $owed,
            'total_owed_amount' => $owed,
            'carry_balance' => (float) $carry,
            'carry_balance_amount' => $carry,
            'total_pending' => (float) $pending,
            'total_calculated' => (float) $get('calculated'),
            'total_approved' => (float) $approved,
            'total_processing' => (float) $processing,
            'total_processed' => (float) $completed,
            'total_settled' => (float) $completed,
            'total_failed' => (float) $failed,
            'total_earned' => (float) $earned,
            'total_platform_fee' => (float) $platformFee,
            'next_payout' => $next ? (float) $next->payout_amount : 0,
            'next_payout_date' => $next?->created_at?->toISO8601String(),
            'payout_counts' => $counts,
        ];
    }
}

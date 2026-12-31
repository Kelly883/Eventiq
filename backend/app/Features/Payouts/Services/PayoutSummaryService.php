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
 *
 * Currency honesty: totals are NEVER summed across currencies.
 * The top-level totals describe only the requested currency
 * (labelled in `currency`, default NGN) — the backward-compatible
 * shape existing clients read — and `byCurrency` carries the same
 * shape for every currency present in the query (plus the
 * requested one, even when empty), keyed by currency code.
 */
class PayoutSummaryService
{
    public function summarize(Builder $query, ?int $organizerId = null, string $currency = 'NGN'): array
    {
        $currency = strtoupper($currency) ?: 'NGN';

        $present = (clone $query)->reorder()
            ->selectRaw("COALESCE(NULLIF(UPPER(currency), ''), 'NGN') as summary_currency")
            ->distinct()
            ->pluck('summary_currency')
            ->map(fn ($c) => strtoupper((string) $c))
            ->all();
        $currencies = array_values(array_unique([$currency, ...$present]));
        sort($currencies);
        // Requested currency first for display, rest alphabetical.
        $currencies = [$currency, ...array_values(array_diff($currencies, [$currency]))];

        $byCurrency = [];
        foreach ($currencies as $code) {
            $byCurrency[$code] = $this->summarizeCurrency($query, $organizerId, $code);
        }

        return $byCurrency[$currency] + [
            'currencies' => $currencies,
            'byCurrency' => $byCurrency,
        ];
    }

    private function summarizeCurrency(Builder $baseQuery, ?int $organizerId, string $currency): array
    {
        // Scope every aggregate below to this one currency. Legacy
        // rows with a blank currency count as NGN (the column
        // default), never as a wildcard.
        $query = (clone $baseQuery)->where(function ($q) use ($currency) {
            $q->whereRaw('UPPER(currency) = ?', [$currency]);
            if ($currency === 'NGN') {
                $q->orWhereNull('currency')->orWhere('currency', '');
            }
        });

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

        // PRD 210 real aggregates (never estimated): last completed
        // payout date, platform fee collected in the last 24h,
        // settlement success rate among completed+failed, and average
        // processing hours (processing start, else creation, to
        // completion) over completed payouts.
        $lastPayoutAt = (clone $query)->where('status', PayoutStatus::Completed->value)
            ->max('completed_at');
        $platformFee24h = Money::normalize((string) (clone $query)
            ->where('status', PayoutStatus::Completed->value)
            ->where('completed_at', '>=', now()->subDay())
            ->sum('platform_commission_amount'));
        $completedCount = $counts[PayoutStatus::Completed->value] ?? 0;
        $failedCount = $counts[PayoutStatus::Failed->value] ?? 0;
        $successRate = ($completedCount + $failedCount) > 0
            ? round($completedCount / ($completedCount + $failedCount) * 100, 1) : null;
        // Audit #58: SQL-side AVG of the processing duration --
        // never hydrate every completed payout row per currency
        // just to average timestamps in PHP.
        $driver = \Illuminate\Support\Facades\DB::connection()->getDriverName();
        $durationHours = $driver === 'pgsql'
            ? 'EXTRACT(EPOCH FROM (completed_at - COALESCE(processing_started_at, created_at))) / 3600'
            : '(julianday(completed_at) - julianday(COALESCE(processing_started_at, created_at))) * 24';
        $avgQuery = (clone $query)->reorder()->where('status', PayoutStatus::Completed->value)
            ->whereNotNull('completed_at');
        $avgQuery->getQuery()->columns = null;
        $avg = $avgQuery->selectRaw("AVG({$durationHours}) as avg_hours")
            ->value('avg_hours');
        $avgProcessingHours = $avg === null ? null : round((float) $avg, 2);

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
            'last_payout_date' => $lastPayoutAt
                ? \Illuminate\Support\Carbon::parse($lastPayoutAt)->toISO8601String() : null,
            'platform_fee_24h' => (float) $platformFee24h,
            'settlement_success_rate' => $successRate,
            'avg_processing_hours' => $avgProcessingHours,
        ];
    }
}

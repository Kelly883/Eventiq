<?php

namespace App\Features\Payouts\Services;

use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Payouts\Models\PayoutCalculationItem;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Support\Money;
use App\Models\Organizer;
use Carbon\Carbon;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;

/**
 * Settlement engine: turns organizer earnings into a Payout ledger
 * entry plus an immutable calculation with line items.
 *
 * Earnings definition (exact):
 * - Gross: SUM(orders.total_amount) for non-soft-deleted orders
 *   with status 'completed' on the organizer's events, created on/before the
 *   period end, not already included in a previous (non-cancelled)
 *   settlement's items. With carry-forward (default), unsettled
 *   orders from before the period start are included — that is how
 *   below-minimum balances roll into the next period.
 * - Refunds deducted: SUM(COALESCE(approved_amount, refund_amount))
 *   for refund_requests with status 'completed' completed on/before
 *   the period end, on the organizer's events, not already settled.
 * - Net revenue = gross - refunds.
 * - Platform commission = policy % of net revenue.
 * - Processing fee = policy % of gross (gateway charged on original).
 * - Tax withholding = policy % of net revenue.
 * - Payout amount = net - commission - processing - tax (floor 0;
 *   non-positive or below-minimum results are skipped, not created).
 * All math is decimal-string (Money/bcmath), rounded half-up 2dp.
 *
 * Idempotency: one non-cancelled payout per organizer+period
 * (partial unique index + pre-check + race catch), and settled
 * order/refund ids are excluded from future calculations, so
 * re-running or overlapping periods never double-pay.
 */
class SettlementService
{
    /**
     * @return array{payout: ?Payout, created: bool, skipped_reason: ?string}
     */
    public function generateForOrganizer(
        Organizer $organizer,
        Carbon $periodStart,
        Carbon $periodEnd,
        bool $carryForward = true,
        bool $force = false,
        ?string $calculatedBy = null,
        ?string $calculatedByUserId = null,
    ): array {
        $existing = Payout::byOrganizer($organizer->id)
            ->where('settlement_period_start_date', $periodStart)
            ->where('settlement_period_end_date', $periodEnd)
            ->where('status', '!=', PayoutStatus::Cancelled->value)
            ->first();
        if ($existing) {
            return ['payout' => $existing, 'created' => false, 'skipped_reason' => 'already_exists'];
        }

        $policy = SettlementPolicy::resolveFor($organizer);
        if (!$policy) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'no_policy'];
        }

        if (!$force && $periodEnd->copy()->addDays((int) $policy->payout_hold_days)->isFuture()) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'hold_period'];
        }

        $settledOrderIds = $this->settledIds('order_id');
        $settledRefundIds = $this->settledIds('refund_request_id');

        $orders = DB::table('orders')
            ->join('events', 'events.id', '=', 'orders.event_id')
            ->where('events.organizer_id', $organizer->id)
            ->where('orders.status', 'completed')
            ->whereNull('orders.deleted_at')
            ->where('orders.created_at', '<=', $periodEnd)
            ->when(!$carryForward, fn ($q) => $q->where('orders.created_at', '>=', $periodStart))
            ->when($settledOrderIds, fn ($q) => $q->whereNotIn('orders.id', $settledOrderIds))
            ->orderBy('orders.created_at')
            ->get(['orders.id', 'orders.event_id', 'orders.total_amount', 'orders.currency']);

        $refunds = DB::table('refund_requests')
            ->join('events', 'events.id', '=', 'refund_requests.event_id')
            ->where('events.organizer_id', $organizer->id)
            ->where('refund_requests.status', 'completed')
            ->whereNotNull('refund_requests.completed_at')
            ->where('refund_requests.completed_at', '<=', $periodEnd)
            ->when(!$carryForward, fn ($q) => $q->where('refund_requests.completed_at', '>=', $periodStart))
            ->when($settledRefundIds, fn ($q) => $q->whereNotIn('refund_requests.id', $settledRefundIds))
            ->whereNull('refund_requests.deleted_at')
            ->orderBy('refund_requests.completed_at')
            ->get([
                'refund_requests.id', 'refund_requests.event_id', 'refund_requests.order_id',
                'refund_requests.approved_amount', 'refund_requests.refund_amount',
                'refund_requests.currency',
            ]);

        if ($orders->isEmpty() && $refunds->isEmpty()) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'no_earnings'];
        }

        $currencies = $orders->pluck('currency')->merge($refunds->pluck('currency'))
            ->filter()->unique()->values();
        if ($currencies->count() > 1) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'mixed_currencies'];
        }
        $currency = $currencies->first() ?? $organizer->currency ?? config('payouts.default_currency', 'NGN');

        $gross = Money::add(...$orders->map(fn ($o) => (string) $o->total_amount)->all() ?: ['0']);
        $refundsDeducted = Money::add(...$refunds->map(
            fn ($r) => (string) ($r->approved_amount ?? $r->refund_amount)
        )->all() ?: ['0']);
        $net = Money::sub($gross, $refundsDeducted);
        $commission = Money::percent($net, $policy->platform_commission_percentage ?? 0);
        $processing = Money::percent($gross, $policy->processing_fee_percentage ?? 0);
        $tax = Money::percent($net, $policy->tax_withholding_percentage ?? 0);
        $payoutAmount = Money::sub(Money::sub(Money::sub($net, $commission), $processing), $tax);

        if (!Money::isPositive($payoutAmount)) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'non_positive_amount'];
        }
        if (!$policy->meetsMinimumPayout($payoutAmount)) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'below_minimum'];
        }

        $ticketsSold = $orders->isEmpty() ? 0 : DB::table('tickets')
            ->whereIn('order_id', $orders->pluck('id')->all())->count();

        try {
            $payout = DB::transaction(function () use (
                $organizer, $policy, $periodStart, $periodEnd, $orders, $refunds,
                $gross, $refundsDeducted, $net, $commission, $processing, $tax,
                $payoutAmount, $currency, $ticketsSold, $calculatedBy, $calculatedByUserId
            ) {
                $payout = new Payout([
                    'organizer_id' => $organizer->id,
                    'settlement_policy_id' => $policy->id,
                    'settlement_period_start_date' => $periodStart,
                    'settlement_period_end_date' => $periodEnd,
                    'currency' => $currency,
                    'payout_method' => 'bank_transfer',
                    'policy_snapshot' => $policy->snapshot(),
                ]);
                $payout->forceFill([
                    'gross_revenue' => $gross,
                    'refunds_deducted' => $refundsDeducted,
                    'net_revenue' => $net,
                    'platform_commission_percentage' => $policy->platform_commission_percentage,
                    'platform_commission_amount' => $commission,
                    'processing_fee_percentage' => $policy->processing_fee_percentage,
                    'processing_fee_amount' => $processing,
                    'tax_withholding_percentage' => $policy->tax_withholding_percentage,
                    'tax_withholding_amount' => $tax,
                    'payout_amount' => $payoutAmount,
                    'status' => PayoutStatus::Calculated,
                    'calculated_at' => now(),
                ])->save();

                $calculation = PayoutCalculation::create([
                    'payout_id' => $payout->id,
                    'organizer_id' => $organizer->id,
                    'settlement_period_start_date' => $periodStart,
                    'settlement_period_end_date' => $periodEnd,
                    'event_ids' => $orders->pluck('event_id')->merge($refunds->pluck('event_id'))
                        ->unique()->values()->all(),
                    'order_ids' => $orders->pluck('id')->all(),
                    'refund_request_ids' => $refunds->pluck('id')->all(),
                    'total_order_count' => $orders->count(),
                    'total_tickets_sold' => $ticketsSold,
                    'total_refunds_processed' => $refunds->count(),
                    'calculation_details' => [
                        'gross_revenue' => $gross,
                        'refunds_deducted' => $refundsDeducted,
                        'net_revenue' => $net,
                        'platform_commission_amount' => $commission,
                        'processing_fee_amount' => $processing,
                        'tax_withholding_amount' => $tax,
                        'payout_amount' => $payoutAmount,
                        'currency' => $currency,
                        'policy_snapshot' => $policy->snapshot(),
                    ],
                    'calculated_at' => now(),
                    'calculated_by' => $calculatedBy ?? 'settlement-engine',
                    'calculated_by_user_id' => $calculatedByUserId,
                    'is_current' => true,
                ]);

                foreach ($orders as $order) {
                    $itemGross = Money::normalize((string) $order->total_amount);
                    $itemCommission = Money::percent($itemGross, $policy->platform_commission_percentage ?? 0);
                    $itemProcessing = Money::percent($itemGross, $policy->processing_fee_percentage ?? 0);
                    $itemTax = Money::percent($itemGross, $policy->tax_withholding_percentage ?? 0);
                    PayoutCalculationItem::create([
                        'payout_calculation_id' => $calculation->id,
                        'event_id' => $order->event_id,
                        'order_id' => $order->id,
                        'gross_amount' => $itemGross,
                        'commission_amount' => $itemCommission,
                        'processing_fee_amount' => $itemProcessing,
                        'tax_withholding_amount' => $itemTax,
                        'net_amount' => Money::sub(Money::sub(Money::sub($itemGross, $itemCommission), $itemProcessing), $itemTax),
                        'item_details' => ['type' => 'order'],
                    ]);
                }
                foreach ($refunds as $refund) {
                    $amount = Money::normalize((string) ($refund->approved_amount ?? $refund->refund_amount));
                    PayoutCalculationItem::create([
                        'payout_calculation_id' => $calculation->id,
                        'event_id' => $refund->event_id,
                        'order_id' => $refund->order_id,
                        'refund_request_id' => $refund->id,
                        'gross_amount' => Money::sub('0', $amount),
                        'commission_amount' => '0.00',
                        'processing_fee_amount' => '0.00',
                        'tax_withholding_amount' => '0.00',
                        'net_amount' => Money::sub('0', $amount),
                        'item_details' => ['type' => 'refund'],
                    ]);
                }

                if ($policy->canAutoApprove($payoutAmount)) {
                    $payout->markAsApproved();
                }

                return $payout->fresh();
            });
        } catch (QueryException $e) {
            // Concurrent run won the organizer+period unique index.
            $existing = Payout::byOrganizer($organizer->id)
                ->where('settlement_period_start_date', $periodStart)
                ->where('settlement_period_end_date', $periodEnd)
                ->where('status', '!=', PayoutStatus::Cancelled->value)
                ->first();
            if ($existing) {
                return ['payout' => $existing, 'created' => false, 'skipped_reason' => 'already_exists'];
            }
            throw $e;
        }

        return ['payout' => $payout, 'created' => true, 'skipped_reason' => null];
    }

    /**
     * Generate settlements for every organizer for the period.
     * @return array<int, array{organizer_id:int, created:bool, skipped_reason:?string, payout_id:?string}>
     */
    public function generateForAll(Carbon $periodStart, Carbon $periodEnd, bool $force = false): array
    {
        $results = [];
        Organizer::query()->orderBy('id')->each(function (Organizer $organizer) use ($periodStart, $periodEnd, $force, &$results) {
            $result = $this->generateForOrganizer($organizer, $periodStart, $periodEnd, force: $force);
            $results[] = [
                'organizer_id' => $organizer->id,
                'created' => $result['created'],
                'skipped_reason' => $result['skipped_reason'],
                'payout_id' => $result['payout']?->id,
            ];
        });
        return $results;
    }

    /** Most recent completed calendar period for a frequency. */
    public static function lastCompletedPeriod(string $frequency, ?Carbon $now = null): array
    {
        $now = $now ?? now();
        return match ($frequency) {
            SettlementPolicy::FREQUENCY_DAILY => [
                $now->copy()->subDay()->startOfDay(),
                $now->copy()->subDay()->endOfDay(),
            ],
            SettlementPolicy::FREQUENCY_BIWEEKLY => [
                $now->copy()->startOfWeek()->subWeeks(2),
                $now->copy()->startOfWeek()->subSecond(),
            ],
            SettlementPolicy::FREQUENCY_MONTHLY => [
                $now->copy()->subMonthNoOverflow()->startOfMonth(),
                $now->copy()->subMonthNoOverflow()->endOfMonth(),
            ],
            default => [ // weekly Mon-Sun
                $now->copy()->startOfWeek()->subWeek(),
                $now->copy()->startOfWeek()->subSecond(),
            ],
        };
    }

    /** Order/refund ids already settled in non-cancelled payouts. */
    private function settledIds(string $column): array
    {
        return DB::table('payout_calculation_items')
            ->join('payout_calculations', 'payout_calculations.id', '=', 'payout_calculation_items.payout_calculation_id')
            ->join('payouts', 'payouts.id', '=', 'payout_calculations.payout_id')
            ->whereNull('payouts.deleted_at')
            ->where('payouts.status', '!=', PayoutStatus::Cancelled->value)
            ->whereNotNull("payout_calculation_items.{$column}")
            ->pluck("payout_calculation_items.{$column}")
            ->all();
    }
}

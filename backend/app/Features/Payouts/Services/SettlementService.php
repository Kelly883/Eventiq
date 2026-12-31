<?php

namespace App\Features\Payouts\Services;

use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\OrganizerBalance;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Payouts\Models\PayoutCalculationItem;
use App\Features\Payouts\Models\SettlementBaseline;
use App\Features\Payouts\Models\SettlementConsumption;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Support\Money;
use App\Models\Organizer;
use Carbon\Carbon;
use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Settlement engine: turns organizer earnings into a Payout ledger
 * entry plus an immutable calculation with line items.
 *
 * Earnings definition (single-source ledger, exact):
 * - Gross: SUM(orders.total_amount) for non-soft-deleted orders in a
 *   PAID status (completed, partially_refunded, refunded, chargeback)
 *   on the organizer's events, created on/after the organizer's
 *   settlement baseline and on/before the period end, not already
 *   consumed by a previous settlement. Refunded/chargeback orders
 *   stay in gross and their money comes back out through deductions —
 *   the old completed-only gross double-counted every refund.
 * - Deductions (each consumed exactly once via settlement_consumptions):
 *   a) completed refund_requests (approved ?? refund amount);
 *   b) chargebacks: payment amount minus completed refund_requests
 *      and already-consumed gateway refunds for that payment
 *      (partial-refund remainder clawback; refunded_amount is NOT
 *      subtracted — the dispute webhook records the chargeback
 *      itself there, which zeroed the deduction);
 *   c) gateway refunds with no refund_request: payments.refunded_amount
 *      minus refund_requests already counted for that order and minus
 *      gateway-refund amounts already consumed.
 * - Net = gross - deductions. Commission/tax = policy % of net
 *   (negative net reverses fees), processing = policy % of gross.
 * - Prior carry balance (negative = clawback debt) is applied; a
 *   non-positive result creates a zero payout, consumes the items and
 *   carries the debt forward in organizer_balances — never dropped.
 *   A positive result below the policy minimum is skipped and rolls
 *   forward unconsumed.
 * - Baseline: first run for an organizer establishes baseline_at at
 *   the period start, so historical earnings that may already have
 *   been paid outside the system are never swept. An admin can move
 *   the baseline explicitly (audited) to include history.
 *
 * Idempotency: one non-cancelled payout per organizer+period, plus
 * partial-unique settled-item consumptions; cancelling a payout
 * releases its consumptions and reverses its balance delta.
 */
class SettlementService
{
    public const PAID_ORDER_STATUSES = ['completed', 'partially_refunded', 'refunded', 'chargeback'];

    /**
     * Per-organizer settlement serialization. The carry balance is
     * read, applied and zeroed/carried across the whole computation,
     * so two concurrent settlements for one organizer (manual +
     * auto, or two periods) must never interleave: both would read
     * the same negative carry and apply it twice. A database-backed
     * cache lock (the established pattern for refund-cap/gateway
     * locks) serializes across processes without holding a DB row
     * lock across the computation behind the pooler.
     */
    public static function withOrganizerLock(int $organizerId, callable $callback, int $waitSeconds = 60): mixed
    {
        return Cache::lock('settlement:organizer:' . $organizerId, 300)
            ->block($waitSeconds, $callback);
    }

    /**
     * @return array{payout: ?Payout, created: bool, skipped_reason: ?string, historical_excluded: int}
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
        return self::withOrganizerLock((int) $organizer->id, fn () => $this->generateForOrganizerLocked(
            $organizer, $periodStart, $periodEnd, $carryForward, $force, $calculatedBy, $calculatedByUserId
        ));
    }

    private function generateForOrganizerLocked(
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
            return ['payout' => $existing, 'created' => false, 'skipped_reason' => 'already_exists', 'historical_excluded' => 0];
        }

        // Tier gate: no settlement is generated while the organizer
        // is unverified or on fraud hold. Earnings are not consumed,
        // so they roll forward and settle once the organizer is
        // verified / cleared. The baseline is still pinned on this
        // first attempted run so earnings from this period onward are
        // not later excluded as pre-baseline history.
        $blockReason = app(\App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class)
            ->payoutBlockReason($organizer);
        if ($blockReason !== null) {
            $this->baselineFor($organizer, $periodStart, $calculatedByUserId);

            return ['payout' => null, 'created' => false, 'skipped_reason' => $blockReason, 'historical_excluded' => 0];
        }

        $policy = SettlementPolicy::resolveFor($organizer);
        if (! $policy) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'no_policy', 'historical_excluded' => 0];
        }

        if (! $force && $periodEnd->copy()->addDays((int) $policy->payout_hold_days)->isFuture()) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'hold_period', 'historical_excluded' => 0];
        }

        $baseline = $this->baselineFor($organizer, $periodStart, $calculatedByUserId);

        // Audit #59: settled-item exclusion is an organizer-scoped
        // anti-join (excludeSettled), never a platform-wide id list
        // materialized in PHP and bound into whereNotIn per
        // organizer. Unsettled rows are processed in chunks; only
        // ids (required for the calculation record) accumulate.
        $historicalQuery = DB::table('orders')
            ->join('events', 'events.id', '=', 'orders.event_id')
            ->where('events.organizer_id', $organizer->id)
            ->whereIn('orders.status', self::PAID_ORDER_STATUSES)
            ->whereNull('orders.deleted_at')
            ->where('orders.created_at', '<', $baseline);
        $this->excludeSettled($historicalQuery, 'orders.id', 'order', 'order_id');
        $historicalExcluded = (int) $historicalQuery->count();

        $orderIds = [];
        $orderEventIds = [];
        $orderCurrencies = [];
        $gross = '0';
        $ordersQuery = DB::table('orders')
            ->join('events', 'events.id', '=', 'orders.event_id')
            ->where('events.organizer_id', $organizer->id)
            ->whereIn('orders.status', self::PAID_ORDER_STATUSES)
            ->whereNull('orders.deleted_at')
            ->where('orders.created_at', '>=', $baseline)
            ->where('orders.created_at', '<=', $periodEnd)
            ->when(! $carryForward, fn ($q) => $q->where('orders.created_at', '>=', $periodStart))
            ->orderBy('orders.created_at')->orderBy('orders.id')
            ->select(['orders.id', 'orders.event_id', 'orders.total_amount', 'orders.currency']);
        $this->excludeSettled($ordersQuery, 'orders.id', 'order', 'order_id');
        $ordersQuery->chunk(500, function ($rows) use (&$orderIds, &$orderEventIds, &$orderCurrencies, &$gross) {
            foreach ($rows as $row) {
                $orderIds[] = $row->id;
                // Sets, not per-row lists (audit #59): event ids and
                // currencies repeat per row and only their distinct
                // values are ever used.
                $orderEventIds[$row->event_id] = true;
                if ($row->currency) {
                    $orderCurrencies[strtoupper((string) $row->currency)] = true;
                }
                $gross = Money::add($gross, (string) $row->total_amount);
            }
        });

        $refundIds = [];
        $refundEventIds = [];
        $refundCurrencies = [];
        $refundDeductions = '0';
        $refundsQuery = DB::table('refund_requests')
            ->join('events', 'events.id', '=', 'refund_requests.event_id')
            ->join('orders', 'orders.id', '=', 'refund_requests.order_id')
            ->where('events.organizer_id', $organizer->id)
            ->where('refund_requests.status', 'completed')
            ->whereNotNull('refund_requests.completed_at')
            ->where('refund_requests.completed_at', '<=', $periodEnd)
            ->where('orders.created_at', '>=', $baseline)
            ->when(! $carryForward, fn ($q) => $q->where('refund_requests.completed_at', '>=', $periodStart))
            ->whereNull('refund_requests.deleted_at')
            ->orderBy('refund_requests.completed_at')->orderBy('refund_requests.id')
            ->select([
                'refund_requests.id', 'refund_requests.event_id', 'refund_requests.order_id',
                'refund_requests.approved_amount', 'refund_requests.refund_amount',
                'refund_requests.currency',
            ]);
        $this->excludeSettled($refundsQuery, 'refund_requests.id', 'refund', 'refund_request_id');
        $refundsQuery->chunk(500, function ($rows) use (&$refundIds, &$refundEventIds, &$refundCurrencies, &$refundDeductions) {
            foreach ($rows as $row) {
                $refundIds[] = $row->id;
                $refundEventIds[$row->event_id] = true;
                if ($row->currency) {
                    $refundCurrencies[strtoupper((string) $row->currency)] = true;
                }
                $refundDeductions = Money::add($refundDeductions, (string) ($row->approved_amount ?? $row->refund_amount));
            }
        });

        $deductions = $this->gatewayDeductions($organizer, $baseline, $periodEnd, $carryForward ? null : $periodStart);

        if ($orderIds === [] && $refundIds === [] && $deductions === []) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'no_earnings', 'historical_excluded' => $historicalExcluded];
        }

        $currencies = collect(array_keys($orderCurrencies))->merge(array_keys($refundCurrencies))
            ->merge(collect($deductions)->pluck('currency')->map(
                fn ($c) => $c ? strtoupper((string) $c) : $c
            ))
            ->filter()->unique()->values();
        if ($currencies->count() > 1) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'mixed_currencies', 'historical_excluded' => $historicalExcluded];
        }
        $currency = $currencies->first() ?? $organizer->currency ?? config('payouts.default_currency', 'NGN');

        $gatewayDeductions = Money::add(...collect($deductions)->map(fn ($d) => $d['amount'])->all() ?: ['0']);
        $refundsDeducted = Money::add($refundDeductions, $gatewayDeductions);
        $net = Money::sub($gross, $refundsDeducted);
        $commission = Money::percent($net, $policy->effectiveCommissionPercentage());
        $processing = Money::percent($gross, $policy->processing_fee_percentage ?? 0);
        $tax = Money::percent($net, $policy->tax_withholding_percentage ?? 0);
        $rawAmount = Money::sub(Money::sub(Money::sub($net, $commission), $processing), $tax);

        $priorBalance = OrganizerBalance::balanceFor((int) $organizer->id, $currency);
        $amountAfterCarry = Money::add($rawAmount, $priorBalance);

        if (Money::isPositive($amountAfterCarry) && ! $policy->meetsMinimumPayout($amountAfterCarry)) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'below_minimum', 'historical_excluded' => $historicalExcluded];
        }

        $payoutAmount = Money::isPositive($amountAfterCarry) ? $amountAfterCarry : '0.00';
        $carryForwardAmount = Money::isPositive($amountAfterCarry) ? '0.00' : Money::sub('0', $amountAfterCarry);
        $balanceAfter = Money::isPositive($amountAfterCarry) ? '0.00' : $amountAfterCarry;
        $balanceDelta = Money::sub($balanceAfter, $priorBalance);
        $carryApplied = Money::compare($priorBalance, '0') < 0
            ? Money::max('0', Money::sub($balanceAfter, $priorBalance))
            : '0.00';

        $ticketsSold = 0;
        foreach (array_chunk($orderIds, 500) as $idChunk) {
            $ticketsSold += DB::table('tickets')->whereIn('order_id', $idChunk)->count();
        }

        try {
            // Autocommit creation, no DB::transaction (25P02 on the
            // Neon pooler). The payout starts Pending — approve
            // requires Calculated — and flips to Calculated only
            // after calculation/items/consumptions/balance all
            // land. Any failure compensates: rows deleted, applied
            // balance delta reversed, so a retry starts clean and
            // no earnings stay consumed by a phantom settlement.
            $payout = (function () use (
                $organizer, $policy, $periodStart, $periodEnd, $orderIds, $orderEventIds, $refundIds, $refundEventIds, $deductions,
                $gross, $refundsDeducted, $net, $commission, $processing, $tax,
                $rawAmount, $payoutAmount, $carryForwardAmount, $carryApplied,
                $priorBalance, $balanceAfter, $balanceDelta,
                $currency, $ticketsSold, $calculatedBy, $calculatedByUserId, $baseline, $historicalExcluded
            ) {
                $payout = new Payout([
                    'organizer_id' => $organizer->id,
                    'settlement_policy_id' => $policy->id,
                    'settlement_period_start_date' => $periodStart,
                    'settlement_period_end_date' => $periodEnd,
                    'currency' => $currency,
                    'payout_method' => 'bank_transfer',
                    'policy_snapshot' => $policy->snapshot(),
                    // Maker attribution for maker-checker approval: the
                    // admin who ran generation (null only for system /
                    // scheduled runs, whose calculated_by names the
                    // system actor instead of a person).
                    'initiated_by' => $calculatedByUserId,
                ]);
                $payout->forceFill([
                    'gross_revenue' => $gross,
                    'refunds_deducted' => $refundsDeducted,
                    'net_revenue' => $net,
                    'platform_commission_percentage' => $policy->effectiveCommissionPercentage(),
                    'platform_commission_amount' => $commission,
                    'processing_fee_percentage' => $policy->processing_fee_percentage,
                    'processing_fee_amount' => $processing,
                    'tax_withholding_percentage' => $policy->tax_withholding_percentage,
                    'tax_withholding_amount' => $tax,
                    'payout_amount' => $payoutAmount,
                    'balance_carry_applied' => $carryApplied,
                    'carry_forward_amount' => $carryForwardAmount,
                    'status' => PayoutStatus::Pending,
                    'calculated_at' => now(),
                ])->save();

                $balanceApplied = false;
                try {
                $calculation = PayoutCalculation::create([
                    'payout_id' => $payout->id,
                    'organizer_id' => $organizer->id,
                    'settlement_period_start_date' => $periodStart,
                    'settlement_period_end_date' => $periodEnd,
                    'event_ids' => collect(array_keys($orderEventIds))->merge(array_keys($refundEventIds))
                        ->merge(collect($deductions)->pluck('event_id'))
                        ->unique()->values()->all(),
                    'order_ids' => $orderIds,
                    'refund_request_ids' => $refundIds,
                    'total_order_count' => count($orderIds),
                    'total_tickets_sold' => $ticketsSold,
                    'total_refunds_processed' => count($refundIds) + count($deductions),
                    'calculation_details' => [
                        'gross_revenue' => $gross,
                        'refunds_deducted' => $refundsDeducted,
                        'net_revenue' => $net,
                        'platform_commission_amount' => $commission,
                        'processing_fee_amount' => $processing,
                        'tax_withholding_amount' => $tax,
                        'raw_payout_amount' => $rawAmount,
                        'payout_amount' => $payoutAmount,
                        'balance_before' => $priorBalance,
                        'balance_after' => $balanceAfter,
                        'balance_delta' => $balanceDelta,
                        'balance_carry_applied' => $carryApplied,
                        'carry_forward_amount' => $carryForwardAmount,
                        'baseline_at' => $baseline->toISO8601String(),
                        'historical_excluded' => $historicalExcluded,
                        'gateway_deductions' => $deductions,
                        'currency' => $currency,
                        'policy_snapshot' => $policy->snapshot(),
                    ],
                    'calculated_at' => now(),
                    'calculated_by' => $calculatedBy ?? 'settlement-engine',
                    'calculated_by_user_id' => $calculatedByUserId,
                    'is_current' => true,
                ]);

                foreach ($this->rowsByIds('orders', $orderIds, ['id', 'event_id', 'total_amount'], 'created_at') as $order) {
                    $itemGross = Money::normalize((string) $order->total_amount);
                    $itemCommission = Money::percent($itemGross, $policy->effectiveCommissionPercentage());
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
                    $this->consume($payout, 'order', $order->id, null, null, $itemGross, $currency);
                }
                foreach ($this->rowsByIds('refund_requests', $refundIds, ['id', 'event_id', 'order_id', 'approved_amount', 'refund_amount'], 'completed_at') as $refund) {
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
                    $this->consume($payout, 'refund', $refund->order_id, $refund->id, null, $amount, $currency);
                }
                foreach ($deductions as $deduction) {
                    PayoutCalculationItem::create([
                        'payout_calculation_id' => $calculation->id,
                        'event_id' => $deduction['event_id'],
                        'order_id' => $deduction['order_id'],
                        'refund_request_id' => null,
                        'gross_amount' => Money::sub('0', $deduction['amount']),
                        'commission_amount' => '0.00',
                        'processing_fee_amount' => '0.00',
                        'tax_withholding_amount' => '0.00',
                        'net_amount' => Money::sub('0', $deduction['amount']),
                        'item_details' => ['type' => $deduction['kind'], 'payment_id' => $deduction['payment_id']],
                    ]);
                    $this->consume($payout, $deduction['kind'], $deduction['order_id'], null, $deduction['payment_id'], $deduction['amount'], $currency, $deduction['consumption_key'] ?? null);
                }

                if (Money::compare($balanceDelta, '0') !== 0) {
                    OrganizerBalance::adjustExpecting((int) $organizer->id, $currency, $balanceDelta, $priorBalance);
                    $balanceApplied = true;
                    if (Schema::hasColumn('payouts', 'balance_applied_at')) {
                        DB::table('payouts')->where('id', $payout->id)
                            ->update(['balance_applied_at' => now(), 'updated_at' => now()]);
                    }
                }

                // Maker-checker: a human maker who owns this organizer
                // never gets auto-approval (approved_by=null would
                // bypass the own-approve bar). System runs
                // (calculatedByUserId null) keep auto-approve.
                $makerOwnsOrganizer = $calculatedByUserId !== null
                    && (string) ($organizer->user_id ?? $organizer->userId ?? '') === (string) $calculatedByUserId;
                $payout->markAsCalculated();
                if (! $makerOwnsOrganizer && Money::isPositive($payoutAmount) && $policy->canAutoApprove($payoutAmount)) {
                    $payout->markAsApproved();
                }
                } catch (\Throwable $e) {
                    \App\Support\AbortedConnectionGuard::clear('settlement.create_compensate', (string) $organizer->id);
                    try {
                        if ($balanceApplied) {
                            OrganizerBalance::adjust((int) $organizer->id, $currency, Money::sub('0', $balanceDelta));
                        }
                        if (Schema::hasTable('settlement_consumptions')) {
                            DB::table('settlement_consumptions')->where('payout_id', $payout->id)->delete();
                        }
                        $calculationIds = DB::table('payout_calculations')->where('payout_id', $payout->id)->pluck('id');
                        DB::table('payout_calculation_items')->whereIn('payout_calculation_id', $calculationIds)->delete();
                        DB::table('payout_calculations')->where('payout_id', $payout->id)->delete();
                        DB::table('payouts')->where('id', $payout->id)->delete();
                    } catch (\Throwable $compensationError) {
                        \Illuminate\Support\Facades\Log::error('Settlement creation compensation failed; pending payout may strand consumed earnings', [
                            'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
                            'error' => $compensationError->getMessage(),
                        ]);
                    }
                    throw $e;
                }

                return $payout->fresh();
            })();
        } catch (\DomainException) {
            return ['payout' => null, 'created' => false, 'skipped_reason' => 'carry_balance_changed', 'historical_excluded' => $historicalExcluded];
        } catch (QueryException $e) {
            // Concurrent run won the organizer+period or settled-item unique index.
            $existing = Payout::byOrganizer($organizer->id)
                ->where('settlement_period_start_date', $periodStart)
                ->where('settlement_period_end_date', $periodEnd)
                ->where('status', '!=', PayoutStatus::Cancelled->value)
                ->first();
            if ($existing) {
                return ['payout' => $existing, 'created' => false, 'skipped_reason' => 'already_exists', 'historical_excluded' => $historicalExcluded];
            }
            throw $e;
        }

        return ['payout' => $payout, 'created' => true, 'skipped_reason' => null, 'historical_excluded' => $historicalExcluded];
    }

    /**
     * Chargeback + gateway-only refund deductions not yet consumed.
     * $onlyOrderIds scopes deductions to orders whose gross this
     * settlement consumes (or already consumed): deducting a
     * chargeback before its order's gross settles would let the
     * gross pay out in full later with the deduction already spent.
     *
     * @return array<int, array{kind:string, payment_id:string, order_id:string, event_id:int, amount:string, currency:?string, consumption_key:string}>
     */
    public function gatewayDeductions(Organizer $organizer, Carbon $baseline, Carbon $periodEnd, ?Carbon $notBefore, ?array $onlyOrderIds = null, bool $includeSettledOrders = false): array
    {
        if (! Schema::hasTable('payments') || ! Schema::hasColumn('payments', 'refunded_amount')) {
            return [];
        }
        // Audit #59: payments processed in chunks; consumption
        // lookups are scoped to this organizer + chunk payment ids
        // (previously every chargeback/gateway-refund consumption
        // platform-wide was plucked into memory).
        $deductions = [];
        $paymentsQuery = DB::table('payments')
            ->join('orders', 'orders.id', '=', 'payments.order_id')
            ->join('events', 'events.id', '=', 'orders.event_id')
            ->where('events.organizer_id', $organizer->id)
            ->where('orders.created_at', '>=', $baseline)
            ->whereNull('orders.deleted_at')
            ->where(function ($q) {
                $q->where('payments.status', 'charged_back')
                    ->orWhere('payments.refunded_amount', '>', 0);
            })
            ->when($onlyOrderIds !== null || $includeSettledOrders, function ($q) use ($onlyOrderIds, $includeSettledOrders, $organizer) {
                $q->where(function ($sub) use ($onlyOrderIds, $includeSettledOrders, $organizer) {
                    foreach (array_chunk(array_values($onlyOrderIds ?? []), 500) as $idChunk) {
                        $sub->orWhereIn('payments.order_id', $idChunk);
                    }
                    if ($includeSettledOrders) {
                        // Audit #59 residual: "or already settled"
                        // was an in-memory list of every settled
                        // order id in the organizer's history
                        // (settledIds) bound into chunked whereIn.
                        // Same scope as a SQL EXISTS over the
                        // consumption ledger / legacy items.
                        if (Schema::hasTable('settlement_consumptions')) {
                            $sub->orWhereExists(function ($exists) use ($organizer) {
                                $exists->selectRaw('1')->from('settlement_consumptions')
                                    ->where('settlement_consumptions.kind', 'order')
                                    ->where('settlement_consumptions.organizer_id', $organizer->id)
                                    ->whereNull('settlement_consumptions.released_at')
                                    ->whereRaw('settlement_consumptions.order_id = CAST(payments.order_id AS TEXT)');
                            });
                        }
                        $sub->orWhereExists(function ($exists) use ($organizer) {
                            $exists->selectRaw('1')->from('payout_calculation_items')
                                ->join('payout_calculations', 'payout_calculations.id', '=', 'payout_calculation_items.payout_calculation_id')
                                ->join('payouts', 'payouts.id', '=', 'payout_calculations.payout_id')
                                ->where('payout_calculations.organizer_id', $organizer->id)
                                ->whereNull('payouts.deleted_at')
                                ->where('payouts.status', '!=', PayoutStatus::Cancelled->value)
                                ->whereNull('payout_calculation_items.refund_request_id')
                                ->whereRaw('CAST(payout_calculation_items.order_id AS TEXT) = CAST(payments.order_id AS TEXT)');
                        });
                    }
                    if (($onlyOrderIds ?? []) === [] && ! $includeSettledOrders) {
                        $sub->whereRaw('1 = 0');
                    }
                });
            })
            ->orderBy('payments.id')
            ->select([
                'payments.id', 'payments.order_id', 'payments.amount', 'payments.currency',
                'payments.status', 'payments.refunded_amount', 'payments.refunded_at',
                'payments.updated_at', 'orders.event_id', 'orders.currency as order_currency',
            ]);
        $paymentsQuery->chunk(500, function ($payments) use ($organizer, $periodEnd, $notBefore, &$deductions) {
        $refundSums = DB::table('refund_requests')
            ->whereIn('order_id', $payments->pluck('order_id')->unique()->all())
            ->where('status', 'completed')->whereNull('deleted_at')
            ->select('order_id')
            ->selectRaw('COALESCE(SUM(COALESCE(approved_amount, refund_amount)), 0) as total')
            ->groupBy('order_id')->pluck('total', 'order_id');

        $paymentIds = $payments->pluck('id')->map(fn ($id) => (string) $id)->all();
        $consumedChargebacks = Schema::hasTable('settlement_consumptions')
            ? DB::table('settlement_consumptions')->where('kind', 'chargeback')
                ->where('organizer_id', $organizer->id)
                ->whereIn('payment_id', $paymentIds)
                ->whereNull('released_at')->pluck('payment_id')->all()
            : [];
        $consumedGateway = Schema::hasTable('settlement_consumptions')
            ? DB::table('settlement_consumptions')->where('kind', 'gateway_refund')
                ->where('organizer_id', $organizer->id)
                ->whereIn('payment_id', $paymentIds)
                ->whereNull('released_at')
                ->select('payment_id')->selectRaw('COALESCE(SUM(amount),0) as total')
                ->groupBy('payment_id')->pluck('total', 'payment_id')
            : collect();

        foreach ($payments as $payment) {
            $when = $payment->refunded_at ?? $payment->updated_at;
            if ($when && Carbon::parse($when)->greaterThan($periodEnd)) {
                continue;
            }
            if ($notBefore && $when && Carbon::parse($when)->lessThan($notBefore)) {
                continue;
            }
            if ($payment->status === 'charged_back') {
                if (in_array((string) $payment->id, array_map('strval', $consumedChargebacks), true)) {
                    continue;
                }
                // A chargeback claws back the whole payment. The
                // deduction is what has NOT already been deducted:
                // completed refund_requests for the order (deducted
                // separately, this period or an earlier one) and
                // gateway-only refunds already consumed. Never
                // subtract payments.refunded_amount here: the
                // dispute webhook records the chargeback itself in
                // refunded_amount, so amount - refunded_amount was
                // ZERO on a full chargeback and the organizer was
                // paid for a charged-back order. (Partial refund
                // then chargeback: refund 4000 deducted as a refund
                // request + 6000 here = the full 10000.)
                $remainder = Money::sub(
                    Money::sub(
                        Money::normalize((string) $payment->amount),
                        Money::normalize((string) ($refundSums[$payment->order_id] ?? 0)),
                    ),
                    Money::normalize((string) ($consumedGateway[$payment->id] ?? 0)),
                );
                if (Money::isPositive($remainder)) {
                    $deductions[] = [
                        'kind' => 'chargeback',
                        'payment_id' => (string) $payment->id,
                        'order_id' => (string) $payment->order_id,
                        'event_id' => (int) $payment->event_id,
                        'amount' => $remainder,
                        'currency' => $payment->currency ?? $payment->order_currency,
                        'consumption_key' => 'chargeback:' . $payment->id,
                    ];
                }
                continue;
            }
            $gatewayOnly = Money::sub(
                Money::normalize((string) ($payment->refunded_amount ?? 0)),
                Money::normalize((string) ($refundSums[$payment->order_id] ?? 0)),
            );
            $unconsumed = Money::sub($gatewayOnly, Money::normalize((string) ($consumedGateway[$payment->id] ?? 0)));
            if (Money::isPositive($unconsumed)) {
                $deductions[] = [
                    'kind' => 'gateway_refund',
                    'payment_id' => (string) $payment->id,
                    'order_id' => (string) $payment->order_id,
                    'event_id' => (int) $payment->event_id,
                    'amount' => $unconsumed,
                    'currency' => $payment->currency ?? $payment->order_currency,
                    // Unique per cumulative gateway-refunded total:
                    // a later partial refund raises the cumulative
                    // and consumes a new delta under a new key,
                    // while a concurrent duplicate computes the
                    // same key and hits the unique index.
                    'consumption_key' => 'gateway_refund:' . $payment->id . ':' . Money::normalize($gatewayOnly),
                ];
            }
        }
        });

        return $deductions;
    }

    private function consume(Payout $payout, string $kind, ?string $orderId, ?string $refundId, ?string $paymentId, string $amount, string $currency, ?string $consumptionKey = null): void
    {
        if (! Schema::hasTable('settlement_consumptions')) {
            return;
        }
        $attrs = [
            'payout_id' => $payout->id,
            'organizer_id' => $payout->organizer_id,
            'kind' => $kind,
            'order_id' => $orderId,
            'refund_request_id' => $refundId,
            'payment_id' => $paymentId,
            'amount' => $amount,
            'currency' => $currency,
        ];
        if ($consumptionKey !== null && Schema::hasColumn('settlement_consumptions', 'consumption_key')) {
            $attrs['consumption_key'] = $consumptionKey;
        }
        SettlementConsumption::create($attrs);
    }

    /** Baseline for an organizer, establishing it on first run. */
    public function baselineFor(Organizer $organizer, Carbon $periodStart, ?string $actorId = null): Carbon
    {
        if (! Schema::hasTable('settlement_baselines')) {
            return $periodStart->copy();
        }
        $row = SettlementBaseline::query()->where('organizer_id', $organizer->id)->first();
        if ($row) {
            return Carbon::parse($row->baseline_at);
        }
        try {
            $row = SettlementBaseline::create([
                'organizer_id' => $organizer->id,
                'baseline_at' => $periodStart,
                'source' => 'first_run',
                'established_by' => $actorId,
            ]);
        } catch (QueryException) {
            $row = SettlementBaseline::query()->where('organizer_id', $organizer->id)->firstOrFail();
        }

        return Carbon::parse($row->baseline_at);
    }

    /**
     * Queue settlement generation for every organizer for the
     * period (audit #59): one unique queued job per organizer,
     * dispatched in id chunks -- the caller no longer runs every
     * organizer's settlement synchronously in one request, holding
     * each organizer lock in sequence. Maker attribution threads
     * through the job so generate-for-all cannot launder the maker.
     *
     * @return array{queued: bool, queued_count: int}
     */
    public function generateForAll(
        Carbon $periodStart,
        Carbon $periodEnd,
        bool $force = false,
        ?string $calculatedBy = null,
        ?string $calculatedByUserId = null,
    ): array {
        $queued = 0;
        Organizer::query()->orderBy('id')->chunkById(100, function ($organizers) use (
            $periodStart, $periodEnd, $force, $calculatedBy, $calculatedByUserId, &$queued
        ) {
            foreach ($organizers as $organizer) {
                \App\Features\Payouts\Jobs\GenerateSettlementForOrganizerJob::dispatch(
                    (int) $organizer->id,
                    $periodStart->toDateTimeString(),
                    $periodEnd->toDateTimeString(),
                    $force,
                    $calculatedBy,
                    $calculatedByUserId,
                );
                $queued++;
            }
        });

        return ['queued' => true, 'queued_count' => $queued];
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
            default => [
                $now->copy()->startOfWeek()->subWeek(),
                $now->copy()->startOfWeek()->subSecond(),
            ],
        };
    }

    /**
     * Audit #59 anti-join: exclude rows already settled (consumption
     * ledger UNION legacy calculation items from non-cancelled
     * payouts) in SQL, scoped by the outer query's organizer --
     * no platform-wide id list is materialized. Both sides are
     * cast to TEXT: payout_calculation_items.order_id /
     * refund_request_id are uuid on Postgres (uuid = text has no
     * operator, SQLSTATE 42883) but text on SQLite, while
     * settlement_consumptions stores varchar ids.
     * $outerColumn,
     * $kind and $column are internal literals only.
     */
    public function excludeSettled($query, string $outerColumn, string $kind, string $column): void
    {
        if (Schema::hasTable('settlement_consumptions')) {
            $query->whereNotExists(function ($sub) use ($outerColumn, $kind, $column) {
                $sub->selectRaw('1')->from('settlement_consumptions')
                    ->where('settlement_consumptions.kind', $kind)
                    ->whereNull('settlement_consumptions.released_at')
                    ->whereRaw("settlement_consumptions.{$column} = CAST({$outerColumn} AS TEXT)");
            });
        }
        $query->whereNotExists(function ($sub) use ($outerColumn, $kind, $column) {
            $sub->selectRaw('1')->from('payout_calculation_items')
                ->join('payout_calculations', 'payout_calculations.id', '=', 'payout_calculation_items.payout_calculation_id')
                ->join('payouts', 'payouts.id', '=', 'payout_calculations.payout_id')
                ->whereNull('payouts.deleted_at')
                ->where('payouts.status', '!=', PayoutStatus::Cancelled->value)
                ->whereRaw("CAST(payout_calculation_items.{$column} AS TEXT) = CAST({$outerColumn} AS TEXT)")
                ->when($kind === 'order', fn ($q) => $q->whereNull('payout_calculation_items.refund_request_id'));
        });
    }

    /**
     * Yield rows for $ids in bounded chunks (audit #59), in
     * $orderColumn order within each chunk.
     */
    private function rowsByIds(string $table, array $ids, array $columns, string $orderColumn): \Generator
    {
        foreach (array_chunk($ids, 500) as $idChunk) {
            $rows = DB::table($table)->whereIn('id', $idChunk)
                ->orderBy($orderColumn)->orderBy('id')
                ->get($columns);
            foreach ($rows as $row) {
                yield $row;
            }
        }
    }

    /**
     * Order/refund ids already settled FOR ONE ORGANIZER:
     * consumption ledger UNION legacy calculation items from
     * non-cancelled payouts (pre-ledger settlements must never
     * re-settle). Audit #59: previously platform-wide.
     */
    public function settledIds(string $column, string $kind, ?int $organizerId = null): array
    {
        // Audit #59: never materialize the platform-wide settled set.
        // Generation paths use excludeSettled()/the gateway EXISTS
        // scope; this remains only as an organizer-scoped lookup.
        if ($organizerId === null) {
            throw new \InvalidArgumentException('settledIds requires an organizer id.');
        }
        $ids = [];
        if (Schema::hasTable('settlement_consumptions')) {
            $ids = DB::table('settlement_consumptions')
                ->where('kind', $kind)->whereNull('released_at')
                ->when($organizerId !== null, fn ($q) => $q->where('organizer_id', $organizerId))
                ->whereNotNull($column)->pluck($column)->all();
        }
        $legacy = DB::table('payout_calculation_items')
            ->join('payout_calculations', 'payout_calculations.id', '=', 'payout_calculation_items.payout_calculation_id')
            ->join('payouts', 'payouts.id', '=', 'payout_calculations.payout_id')
            ->whereNull('payouts.deleted_at')
            ->where('payouts.status', '!=', PayoutStatus::Cancelled->value)
            ->when($organizerId !== null, fn ($q) => $q->where('payout_calculations.organizer_id', $organizerId))
            ->whereNotNull("payout_calculation_items.{$column}")
            ->when($kind === 'order', fn ($q) => $q->whereNull('payout_calculation_items.refund_request_id'))
            ->pluck("payout_calculation_items.{$column}")
            ->all();

        return array_values(array_unique(array_map('strval', array_merge($ids, $legacy))));
    }
}

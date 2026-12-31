<?php

namespace App\Features\Payouts\Controllers;

use App\Features\Payment\Jobs\ProcessOrganizerPayoutJob;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Policies\PayoutPolicy;
use App\Features\Payouts\Requests\ProcessPayoutRequest;
use App\Features\Payouts\Requests\StorePayoutRequest;
use App\Features\Payouts\Requests\UpdateSettlementPolicyRequest;
use App\Features\Payouts\Resources\PayoutResource;
use App\Features\Payouts\Resources\SettlementPolicyResource;
use App\Features\Payouts\Services\PayoutTransferService;
use App\Features\Payouts\Services\SettlementService;
use App\Features\Payouts\Support\Money;
use App\Http\Controllers\Controller;
use App\Models\Organizer;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class AdminSettlementController extends Controller
{
    private function audit(string $action, Payout $payout, Request $request, array $changes = []): void
    {
        try {
            app(\App\Features\Compliance\Services\AuditLogService::class)->log(
                $action, 'payout', $payout->id,
                $changes + [
                    'amount' => (string) $payout->payout_amount,
                    'currency' => $payout->currency,
                    'bank_account_last4' => $payout->payoutMethod?->last4(),
                ],
                $request->user()?->id,
            );
        } catch (\Throwable) {
        }
    }

    private function requireAdmin(Request $request): void
    {
        $user = $request->user();
        if (! $user || ! $user->isAdmin()) {
            abort(403, 'Only admins can access settlement management.');
        }
    }

    private function filteredQuery(Request $request)
    {
        $request->validate([
            'status' => ['nullable', 'string', 'in:pending,calculated,approved,processing,completed,failed,cancelled'],
            'statuses' => ['nullable', 'array', 'max:7'],
            'statuses.*' => ['string', 'in:pending,calculated,approved,processing,completed,failed,cancelled'],
            'organizer_id' => ['nullable', 'integer'],
            'currency' => ['nullable', 'string', 'size:3'],
            'event_id' => ['nullable', 'integer', 'min:1'],
            'search' => ['nullable', 'string', 'max:100'],
            'start_date' => ['nullable', 'date_format:Y-m-d'],
            'end_date' => ['nullable', 'date_format:Y-m-d', 'after_or_equal:start_date'],
            // PRD 210 revenue-range filter (gross revenue).
            'min_revenue' => ['nullable', 'numeric', 'min:0'],
            'max_revenue' => ['nullable', 'numeric', 'min:0', 'gte:min_revenue'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:500'],
            // Step 237 server-side sort whitelist (422 unknown).
            'sort_by' => ['nullable', 'string', 'in:created_at,payout_amount,gross_revenue,status'],
            'sort_order' => ['nullable', 'string', 'in:asc,desc'],
        ]);
        $query = Payout::with(['calculation', 'organizer', 'settlementPolicy', 'payoutMethod']);
        if ($request->filled('status')) {
            $query->where('status', $request->status);
        }
        if ($request->filled('statuses')) {
            $query->whereIn('status', $request->input('statuses'));
        }
        if ($request->filled('organizer_id')) {
            $query->where('organizer_id', $request->organizer_id);
        }
        if ($request->filled('currency')) {
            $query->where('currency', strtoupper($request->currency));
        }
        if ($request->filled('event_id')) {
            $eventId = (int) $request->event_id;
            $query->whereExists(function ($sub) use ($eventId) {
                $sub->selectRaw('1')->from('payout_calculation_items')
                    ->join('payout_calculations', 'payout_calculations.id', '=', 'payout_calculation_items.payout_calculation_id')
                    ->whereColumn('payout_calculations.payout_id', 'payouts.id')
                    ->where('payout_calculation_items.event_id', $eventId);
            });
        }
        if ($request->filled('search')) {
            $like = \App\Support\LikeSearch::pattern(strtolower((string) $request->search));
            $query->where(function ($q) use ($like) {
                // CAST: LIKE on a bigint/uuid id is a Postgres error.
                $q->whereRaw("CAST(payouts.id AS TEXT) LIKE ? ESCAPE '!'", [$like])
                    ->orWhereRaw("LOWER(payouts.gateway_reference) LIKE ? ESCAPE '!'", [$like])
                    ->orWhereHas('organizer', fn ($o) => $o
                        ->whereRaw('LOWER("displayName") LIKE ? ESCAPE \'!\'', [$like])
                        ->orWhereRaw("LOWER(email) LIKE ? ESCAPE '!'", [$like]));
            });
        }
        if ($request->filled('start_date')) {
            $query->where('created_at', '>=', $request->start_date . ' 00:00:00');
        }
        if ($request->filled('end_date')) {
            $query->where('created_at', '<=', $request->end_date . ' 23:59:59');
        }
        if ($request->filled('min_revenue')) {
            $query->where('gross_revenue', '>=', $request->min_revenue);
        }
        if ($request->filled('max_revenue')) {
            $query->where('gross_revenue', '<=', $request->max_revenue);
        }

        $sortBy = $request->input('sort_by', 'created_at');
        $sortOrder = $request->input('sort_order', 'desc');

        return $query->orderBy($sortBy, $sortOrder)->orderBy('id', $sortOrder);
    }

    public function index(Request $request)
    {
        $this->requireAdmin($request);
        $perPage = min(max((int) $request->input('per_page', 10), 1), 100);
        return PayoutResource::collection($this->filteredQuery($request)->paginate($perPage));
    }

    public function show(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        if (!(new PayoutPolicy())->viewAdmin($request->user(), $payout)) {
            abort(403);
        }
        $payout->load(['calculation.items', 'organizer', 'settlementPolicy', 'transfer']);
        return new PayoutResource($payout);
    }

    public function summary(Request $request)
    {
        $this->requireAdmin($request);
        $request->validate([
            'currency' => ['nullable', 'string', 'size:3'],
            'organizer_id' => ['nullable', 'integer'],
        ]);
        $query = Payout::query();
        if ($request->filled('organizer_id')) {
            $query->where('organizer_id', $request->organizer_id);
        }
        if ($request->filled('currency')) {
            $query->where('currency', strtoupper($request->currency));
        }

        return response()->json(
            app(\App\Features\Payouts\Services\PayoutSummaryService::class)->summarize(
                $query,
                $request->filled('organizer_id') ? (int) $request->organizer_id : null,
                strtoupper((string) $request->input('currency', 'NGN')),
            )
        );
    }

    /**
     * Manual settlement: amounts computed from policy percentages.
     * Consumes the unsettled paid orders (and completed refunds) it
     * pays for — explicit order_ids, or all unsettled in the period —
     * so the engine can never pay the same earnings again. Gross /
     * refunds must equal the consumed totals when any are consumed;
     * a pure adjustment with no orders requires notes. Prior clawback
     * carry balance is applied. Maker-checker: creator cannot approve.
     */
    public function store(StorePayoutRequest $request, SettlementService $settlements)
    {
        $this->requireAdmin($request);
        $validated = $request->validated();
        $organizer = Organizer::findOrFail($validated['organizer_id']);
        $this->assertNotOwnOrganizer($request, $organizer);
        // Tier gate: manual settlement creation is settlement
        // generation — blocked while unverified / fraud-held, same
        // as SettlementService. Maker-checker approval is unchanged.
        $blockReason = app(\App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class)
            ->payoutBlockReason($organizer);
        if ($blockReason !== null) {
            throw ValidationException::withMessages([
                'organizer_id' => ['Settlement blocked by organizer verification/compliance: '.$blockReason.'.'], 
            ]);
        }
        $policy = isset($validated['settlement_policy_id'])
            ? SettlementPolicy::findOrFail($validated['settlement_policy_id'])
            : SettlementPolicy::resolveFor($organizer);
        if (! $policy) {
            throw ValidationException::withMessages([
                'settlement_policy_id' => ['No active settlement policy for this organizer.'],
            ]);
        }
        if (! $policy->is_active
            || ($policy->organizer_id !== null && (int) $policy->organizer_id !== (int) $organizer->id)) {
            throw ValidationException::withMessages([
                'settlement_policy_id' => ['Settlement policy is inactive or belongs to another organizer.'],
            ]);
        }

        // Same per-organizer lock as the auto engine: manual and
        // auto settlements must never read/apply the same negative
        // carry (or consume the same deductions) concurrently.
        return SettlementService::withOrganizerLock(
            (int) $organizer->id,
            fn () => $this->storeLocked($request, $settlements, $validated, $organizer, $policy)
        );
    }

    private function storeLocked(StorePayoutRequest $request, SettlementService $settlements, array $validated, Organizer $organizer, SettlementPolicy $policy)
    {
        $periodStart = Carbon::parse($validated['settlement_period_start_date'])->startOfDay();
        $periodEnd = Carbon::parse($validated['settlement_period_end_date'])->endOfDay();
        $baseline = $settlements->baselineFor($organizer, $periodStart, $request->user()?->id);
        $currency = strtoupper((string) ($validated['currency'] ?? $organizer->currency ?? 'NGN'));

        // Audit #59: anti-join exclusion, not a settled-id list.
        // Gateway deductions scope to this settlement's orders plus
        // already-settled orders via SQL EXISTS (includeSettledOrders
        // below) -- the organizer's whole settled history is no
        // longer materialized into memory per manual settlement.
        $ordersQuery = DB::table('orders')
            ->join('events', 'events.id', '=', 'orders.event_id')
            ->where('events.organizer_id', $organizer->id)
            ->whereIn('orders.status', SettlementService::PAID_ORDER_STATUSES)
            ->whereNull('orders.deleted_at')
            ->where('orders.created_at', '>=', $baseline)
            ->where('orders.created_at', '<=', $periodEnd);
        $settlements->excludeSettled($ordersQuery, 'orders.id', 'order', 'order_id');
        if (! empty($validated['order_ids'])) {
            $ordersQuery->whereIn('orders.id', $validated['order_ids']);
        } else {
            $ordersQuery->where('orders.created_at', '>=', $periodStart);
        }
        $orders = $ordersQuery->orderBy('orders.created_at')
            ->get(['orders.id', 'orders.event_id', 'orders.total_amount', 'orders.currency']);
        if (! empty($validated['order_ids']) && $orders->count() !== count(array_unique($validated['order_ids']))) {
            throw ValidationException::withMessages([
                'order_ids' => ['Some orders are not unsettled paid orders for this organizer (already settled, before baseline, or not theirs).'],
            ]);
        }

        $refundsQuery = DB::table('refund_requests')
            ->join('events', 'events.id', '=', 'refund_requests.event_id')
            ->join('orders', 'orders.id', '=', 'refund_requests.order_id')
            ->where('events.organizer_id', $organizer->id)
            ->where('refund_requests.status', 'completed')
            ->whereNotNull('refund_requests.completed_at')
            ->where('refund_requests.completed_at', '<=', $periodEnd)
            ->where('orders.created_at', '>=', $baseline)
            ->whereNull('refund_requests.deleted_at');
        $settlements->excludeSettled($refundsQuery, 'refund_requests.id', 'refund', 'refund_request_id');
        $refunds = $refundsQuery
            ->get(['refund_requests.id', 'refund_requests.event_id', 'refund_requests.order_id',
                'refund_requests.approved_amount', 'refund_requests.refund_amount', 'refund_requests.currency']);

        // Gateway refunds / chargebacks with no (or beyond) refund
        // requests: the auto engine deducts these, manual settlement
        // previously ignored them and paid the organizer money the
        // gateway had already clawed back. Scope to orders whose
        // gross this settlement consumes or already consumed.
        $deductions = $settlements->gatewayDeductions(
            $organizer, $baseline, $periodEnd, null,
            $orders->pluck('id')->map(fn ($id) => (string) $id)->all(),
            includeSettledOrders: true,
        );

        // One currency per settlement: paying NGN amounts computed
        // from USD orders/refunds (or vice versa) misstates money.
        $itemCurrencies = $orders->pluck('currency')->merge($refunds->pluck('currency'))
            ->merge(collect($deductions)->pluck('currency'))
            ->filter()->map(fn ($c) => strtoupper((string) $c))->unique()->values();
        if ($itemCurrencies->count() > 1 || ($itemCurrencies->count() === 1 && $itemCurrencies->first() !== $currency)) {
            throw ValidationException::withMessages([
                'currency' => ['Settlement currency (' . $currency . ') does not match the consumed orders/refunds currency ('
                    . $itemCurrencies->implode(', ') . '). Settle each currency separately.'],
            ]);
        }

        $gross = Money::normalize((string) $validated['gross_revenue']);
        $refundsDeducted = Money::normalize((string) ($validated['refunds_deducted'] ?? 0));
        $ordersTotal = Money::add(...$orders->map(fn ($o) => (string) $o->total_amount)->all() ?: ['0']);
        $refundRequestsTotal = Money::add(...$refunds->map(
            fn ($r) => (string) ($r->approved_amount ?? $r->refund_amount))->all() ?: ['0']);
        $gatewayDeductionsTotal = Money::add(...collect($deductions)->map(fn ($d) => $d['amount'])->all() ?: ['0']);
        $refundsTotal = Money::add($refundRequestsTotal, $gatewayDeductionsTotal);

        if ($orders->isNotEmpty() && Money::compare($gross, $ordersTotal) !== 0) {
            throw ValidationException::withMessages([
                'gross_revenue' => ["Gross must equal the consumed orders total ({$ordersTotal}) so no earnings are silently dropped or double-paid. Pass order_ids to settle a subset."],
            ]);
        }
        if (($orders->isNotEmpty() || $refunds->isNotEmpty() || $deductions !== [])
            && Money::compare($refundsDeducted, $refundsTotal) !== 0) {
            throw ValidationException::withMessages([
                'refunds_deducted' => ["Refunds deducted must equal unsettled completed refunds ({$refundRequestsTotal}) plus gateway refunds/chargebacks ({$gatewayDeductionsTotal}) = {$refundsTotal}."],
            ]);
        }
        if ($orders->isEmpty() && empty($validated['notes'])) {
            throw ValidationException::withMessages([
                'notes' => ['A manual settlement with no orders to consume is an adjustment and requires notes explaining it.'],
            ]);
        }

        $net = Money::sub($gross, $refundsDeducted);
        $commission = Money::percent($net, $policy->effectiveCommissionPercentage());
        $processing = Money::percent($gross, $policy->processing_fee_percentage ?? 0);
        $tax = Money::percent($net, $policy->tax_withholding_percentage ?? 0);
        $rawAmount = Money::sub(Money::sub(Money::sub($net, $commission), $processing), $tax);

        $priorBalance = \App\Features\Payouts\Models\OrganizerBalance::balanceFor((int) $organizer->id, $currency);
        $amount = Money::add($rawAmount, $priorBalance);
        if (! Money::isPositive($amount)) {
            throw ValidationException::withMessages([
                'gross_revenue' => ['Computed payout amount is not positive after applying carry balance (' . $priorBalance . ').'],
            ]);
        }
        $balanceDelta = Money::sub('0', $priorBalance);
        $carryApplied = Money::compare($priorBalance, '0') < 0 ? Money::sub('0', $priorBalance) : '0.00';

        try {
        // Autocommit creation, no DB::transaction (25P02 on the
        // Neon pooler): payout starts Pending (approve requires
        // Calculated), flips at the end; failure compensates rows
        // + applied balance delta. See SettlementService.
        $payout = (function () use (
            $request, $validated, $organizer, $policy, $orders, $refunds, $deductions,
            $periodStart, $periodEnd, $gross, $refundsDeducted, $net,
            $commission, $processing, $tax, $rawAmount, $amount,
            $priorBalance, $balanceDelta, $carryApplied, $currency, $baseline
        ) {
            $payout = new Payout([
                'organizer_id' => $organizer->id,
                'settlement_policy_id' => $policy->id,
                'settlement_period_start_date' => $periodStart,
                'settlement_period_end_date' => $periodEnd,
                'currency' => $currency,
                'payout_method' => $validated['payout_method'] ?? 'bank_transfer',
                'policy_snapshot' => $policy->snapshot(),
                'initiated_by' => $request->user()?->id,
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
                'payout_amount' => $amount,
                'balance_carry_applied' => $carryApplied,
                'carry_forward_amount' => '0.00',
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
                'event_ids' => $orders->pluck('event_id')->merge($refunds->pluck('event_id'))->merge(collect($deductions)->pluck('event_id'))->unique()->values()->all(),
                'order_ids' => $orders->pluck('id')->all(),
                'refund_request_ids' => $refunds->pluck('id')->all(),
                'total_order_count' => $orders->count(),
                'total_refunds_processed' => $refunds->count() + count($deductions),
                'calculation_details' => [
                    'manual' => true,
                    'notes' => $validated['notes'] ?? null,
                    'gross_revenue' => $gross,
                    'refunds_deducted' => $refundsDeducted,
                    'net_revenue' => $net,
                    'platform_commission_amount' => $commission,
                    'processing_fee_amount' => $processing,
                    'tax_withholding_amount' => $tax,
                    'raw_payout_amount' => $rawAmount,
                    'payout_amount' => $amount,
                    'balance_before' => $priorBalance,
                    'balance_after' => '0.00',
                    'balance_delta' => $balanceDelta,
                    'balance_carry_applied' => $carryApplied,
                    'gateway_deductions' => $deductions,
                    'baseline_at' => $baseline->toISO8601String(),
                    'currency' => $currency,
                    'policy_snapshot' => $policy->snapshot(),
                ],
                'calculated_at' => now(),
                'calculated_by' => 'admin:' . $request->user()?->id,
                'calculated_by_user_id' => $request->user()?->id,
                'is_current' => true,
            ]);

            foreach ($orders as $order) {
                \App\Features\Payouts\Models\PayoutCalculationItem::create([
                    'payout_calculation_id' => $calculation->id,
                    'event_id' => $order->event_id,
                    'order_id' => $order->id,
                    'gross_amount' => Money::normalize((string) $order->total_amount),
                    'commission_amount' => '0.00',
                    'processing_fee_amount' => '0.00',
                    'tax_withholding_amount' => '0.00',
                    'net_amount' => Money::normalize((string) $order->total_amount),
                    'item_details' => ['type' => 'order', 'manual' => true],
                ]);
                if (\Illuminate\Support\Facades\Schema::hasTable('settlement_consumptions')) {
                    \App\Features\Payouts\Models\SettlementConsumption::create([
                        'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
                        'kind' => 'order', 'order_id' => $order->id,
                        'amount' => Money::normalize((string) $order->total_amount),
                        'currency' => $currency,
                    ]);
                }
            }
            foreach ($refunds as $refund) {
                $refundAmount = Money::normalize((string) ($refund->approved_amount ?? $refund->refund_amount));
                \App\Features\Payouts\Models\PayoutCalculationItem::create([
                    'payout_calculation_id' => $calculation->id,
                    'event_id' => $refund->event_id,
                    'order_id' => $refund->order_id,
                    'refund_request_id' => $refund->id,
                    'gross_amount' => Money::sub('0', $refundAmount),
                    'commission_amount' => '0.00',
                    'processing_fee_amount' => '0.00',
                    'tax_withholding_amount' => '0.00',
                    'net_amount' => Money::sub('0', $refundAmount),
                    'item_details' => ['type' => 'refund', 'manual' => true],
                ]);
                if (\Illuminate\Support\Facades\Schema::hasTable('settlement_consumptions')) {
                    \App\Features\Payouts\Models\SettlementConsumption::create([
                        'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
                        'kind' => 'refund', 'order_id' => $refund->order_id,
                        'refund_request_id' => $refund->id,
                        'amount' => $refundAmount, 'currency' => $currency,
                    ]);
                }
            }
            foreach ($deductions as $deduction) {
                \App\Features\Payouts\Models\PayoutCalculationItem::create([
                    'payout_calculation_id' => $calculation->id,
                    'event_id' => $deduction['event_id'],
                    'order_id' => $deduction['order_id'],
                    'refund_request_id' => null,
                    'gross_amount' => Money::sub('0', $deduction['amount']),
                    'commission_amount' => '0.00',
                    'processing_fee_amount' => '0.00',
                    'tax_withholding_amount' => '0.00',
                    'net_amount' => Money::sub('0', $deduction['amount']),
                    'item_details' => ['type' => $deduction['kind'], 'payment_id' => $deduction['payment_id'], 'manual' => true],
                ]);
                if (\Illuminate\Support\Facades\Schema::hasTable('settlement_consumptions')) {
                    $attrs = [
                        'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
                        'kind' => $deduction['kind'], 'order_id' => $deduction['order_id'],
                        'payment_id' => $deduction['payment_id'],
                        'amount' => $deduction['amount'], 'currency' => $currency,
                    ];
                    if (\Illuminate\Support\Facades\Schema::hasColumn('settlement_consumptions', 'consumption_key')) {
                        $attrs['consumption_key'] = $deduction['consumption_key'] ?? null;
                    }
                    \App\Features\Payouts\Models\SettlementConsumption::create($attrs);
                }
            }
            if (Money::compare($balanceDelta, '0') !== 0) {
                \App\Features\Payouts\Models\OrganizerBalance::adjustExpecting((int) $organizer->id, $currency, $balanceDelta, $priorBalance);
                $balanceApplied = true;
                if (\Illuminate\Support\Facades\Schema::hasColumn('payouts', 'balance_applied_at')) {
                    DB::table('payouts')->where('id', $payout->id)
                        ->update(['balance_applied_at' => now(), 'updated_at' => now()]);
                }
            }
            $payout->markAsCalculated();
            } catch (\Throwable $e) {
                \App\Support\AbortedConnectionGuard::clear('settlement.manual_create_compensate', (string) $organizer->id);
                try {
                    if ($balanceApplied) {
                        \App\Features\Payouts\Models\OrganizerBalance::adjust((int) $organizer->id, $currency, Money::sub('0', $balanceDelta));
                    }
                    if (\Illuminate\Support\Facades\Schema::hasTable('settlement_consumptions')) {
                        DB::table('settlement_consumptions')->where('payout_id', $payout->id)->delete();
                    }
                    $calculationIds = DB::table('payout_calculations')->where('payout_id', $payout->id)->pluck('id');
                    DB::table('payout_calculation_items')->whereIn('payout_calculation_id', $calculationIds)->delete();
                    DB::table('payout_calculations')->where('payout_id', $payout->id)->delete();
                    DB::table('payouts')->where('id', $payout->id)->delete();
                } catch (\Throwable $compensationError) {
                    \Illuminate\Support\Facades\Log::error('Manual settlement compensation failed; pending payout may strand consumed earnings', [
                        'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
                        'error' => $compensationError->getMessage(),
                    ]);
                }
                throw $e;
            }

            return $payout;
        })();
        } catch (\DomainException $e) {
            throw ValidationException::withMessages(['organizer_id' => [$e->getMessage()]]);
        }

        $this->audit('payout.manual_created', $payout, $request, [
            'organizer_id' => (int) $organizer->id,
            'gross_revenue' => $gross,
            'refunds_deducted' => $refundsDeducted,
            'orders_consumed' => $orders->count(),
            'notes' => $validated['notes'] ?? null,
        ]);
        $payout->load(['calculation', 'organizer', 'settlementPolicy', 'payoutMethod']);
        return (new PayoutResource($payout))->response()->setStatusCode(201);
    }

    public function approve(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        $ownerId = $payout->organizer?->user_id ?? $payout->organizer?->userId ?? null;
        if ($ownerId !== null && (string) $ownerId === (string) $request->user()->id) {
            throw ValidationException::withMessages([
                'payout' => ['You cannot approve a settlement for your own organizer account — another admin must approve it.'],
            ]);
        }
        $maker = $payout->makerId();
        if ($maker !== null && $maker === (string) $request->user()->id) {
            throw ValidationException::withMessages([
                'payout' => ['Maker-checker: the admin who created this settlement cannot approve it. Another admin must approve.'],
            ]);
        }
        if (! (new PayoutPolicy())->approve($request->user(), $payout)) {
            abort(403);
        }
        if ($payout->status !== PayoutStatus::Calculated) {
            throw ValidationException::withMessages([
                'payout' => ['Only a calculated settlement can be approved (current status: '
                    . ($payout->status instanceof PayoutStatus ? $payout->status->value : (string) $payout->status) . ').'],
            ]);
        }
        try {
            $payout->markAsApproved($request->user()?->id);
            $this->audit('payout.approved', $payout->fresh(), $request);
        } catch (\RuntimeException $e) {
            throw ValidationException::withMessages(['payout' => [$e->getMessage()]]);
        }
        return new PayoutResource($payout->fresh());
    }

    public function reject(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        $request->validate(['notes' => ['nullable', 'string', 'max:1000']]);
        // Rejection of an unpaid settlement is cancellation.
        try {
            $payout->markAsCancelled($request->input('notes', 'Rejected by admin'));
            $this->audit('payout.cancelled', $payout->fresh(), $request, [
                'notes' => $request->input('notes'),
            ]);
        } catch (\RuntimeException $e) {
            throw ValidationException::withMessages(['payout' => [$e->getMessage()]]);
        }
        return new PayoutResource($payout->fresh());
    }

    public function cancel(Request $request, Payout $payout)
    {
        return $this->reject($request, $payout);
    }

    /**
     * Claim + transfer. Never simulates completion: the payout only
     * completes when the gateway transfer succeeds.
     */
    public function processPayout(ProcessPayoutRequest $request, Payout $payout, PayoutTransferService $transfers)
    {
        $this->requireAdmin($request);
        if (!(new PayoutPolicy())->process($request->user(), $payout)) {
            abort(403);
        }
        $overrideReason = $request->validated()['fraud_override_reason'] ?? null;
        if ($overrideReason !== null && ! $request->user()->isSuperAdmin()) {
            abort(403, 'Only a superadmin can override a fraud hold.');
        }
        try {
            $payout = $transfers->process(
                $payout, $request->user()?->id, $request->validated()['gateway'] ?? null,
                fraudOverride: $overrideReason !== null,
                fraudOverrideReason: $overrideReason,
            );
        } catch (\RuntimeException $e) {
            $fresh = $payout->fresh();
            if ($fresh->status === PayoutStatus::Failed) {
                return response()->json([
                    'message' => 'Gateway transfer failed: ' . $e->getMessage(),
                    'data' => new PayoutResource($fresh),
                ], 502);
            }
            throw ValidationException::withMessages(['payout' => [$e->getMessage()]]);
        }
        $this->audit('payout.process_triggered', $payout, $request);
        $payout->load(['calculation', 'organizer', 'settlementPolicy']);
        return new PayoutResource($payout);
    }

    public function retry(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        // Retry dispatches the transfer job: same own-payout bar
        // as process.
        if (! (new PayoutPolicy())->process($request->user(), $payout)) {
            abort(403);
        }
        if (!$payout->canRetry()) {
            throw ValidationException::withMessages([
                'payout' => ['Payout is not retryable (status, retry limit, or backoff).'],
            ]);
        }
        $this->audit('payout.retry_requested', $payout, $request, [
            'retry_count' => $payout->retry_count,
        ]);
        ProcessOrganizerPayoutJob::dispatch($payout->id, $request->user()?->id);
        return response()->json(['message' => 'Retry dispatched.', 'data' => new PayoutResource($payout)]);
    }

    public function failPayout(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        // Same own-payout bar as process/retry: failing your own
        // settlement manufactures a retryable state.
        if (! (new PayoutPolicy())->process($request->user(), $payout)) {
            abort(403);
        }
        $request->validate(['notes' => ['nullable', 'string', 'max:1000']]);
        try {
            $payout->markAsFailed($request->input('notes', 'Marked failed by admin'));
            $this->audit('payout.failed', $payout->fresh(), $request, [
                'notes' => $request->input('notes'),
                'retry_count' => $payout->retry_count,
            ]);
        } catch (\RuntimeException $e) {
            throw ValidationException::withMessages(['payout' => [$e->getMessage()]]);
        }
        return new PayoutResource($payout->fresh());
    }

    /** Run the settlement engine for a period (default last completed). */
    public function generate(Request $request, SettlementService $settlements)
    {
        $this->requireAdmin($request);
        $validated = $request->validate([
            'period_start' => ['sometimes', 'date'],
            'period_end' => ['sometimes', 'date', 'after_or_equal:period_start'],
            'organizer_id' => ['sometimes', 'integer', 'exists:organizers,id'],
            'force' => ['sometimes', 'boolean'],
        ]);

        if (isset($validated['period_start'], $validated['period_end'])) {
            $start = Carbon::parse($validated['period_start'])->startOfDay();
            $end = Carbon::parse($validated['period_end'])->endOfDay();
        } else {
            [$start, $end] = SettlementService::lastCompletedPeriod(SettlementPolicy::FREQUENCY_WEEKLY);
        }

        if (isset($validated['organizer_id'])) {
            $organizer = Organizer::findOrFail($validated['organizer_id']);
            $result = $settlements->generateForOrganizer(
                $organizer, $start, $end,
                force: (bool) ($validated['force'] ?? false),
                calculatedBy: 'admin:' . $request->user()?->id,
                calculatedByUserId: $request->user()?->id,
            );
            $this->auditGenerate($request, $organizer->id, $start, $end, (bool) ($validated['force'] ?? false));
            return response()->json([
                'created' => $result['created'],
                'skipped_reason' => $result['skipped_reason'],
                'historical_excluded' => $result['historical_excluded'] ?? 0,
                'data' => $result['payout'] ? new PayoutResource($result['payout']) : null,
            ]);
        }

        // Audit #59: generate-for-all queues one job per organizer
        // instead of running every settlement in this request.
        $queued = $settlements->generateForAll(
            $start, $end, (bool) ($validated['force'] ?? false),
            calculatedBy: 'admin:' . $request->user()?->id,
            calculatedByUserId: $request->user()?->id,
        );

        $this->auditGenerate($request, null, $start, $end, (bool) ($validated['force'] ?? false));
        return response()->json([
            'period_start' => $start->toISO8601String(),
            'period_end' => $end->toISO8601String(),
            'queued' => true,
            'queued_count' => $queued['queued_count'],
            // Back-compat: per-organizer results are no longer
            // computed synchronously; settlements appear as jobs run.
            'results' => [],
        ], 202);
    }

    public function settlementPolicies(Request $request)
    {
        $this->requireAdmin($request);
        return SettlementPolicyResource::collection(
            SettlementPolicy::orderByDesc('created_at')->limit(500)->get()
        );
    }

    public function storeSettlementPolicy(UpdateSettlementPolicyRequest $request)
    {
        $this->requireAdmin($request);
        if (! empty($request->validated()['organizer_id'])) {
            $this->assertNotOwnOrganizer($request, Organizer::findOrFail($request->validated()['organizer_id']));
        }
        $policy = SettlementPolicy::create($request->validated());
        $this->auditPolicy('settlement_policy.created', $policy, $request, $request->validated());
        return (new SettlementPolicyResource($policy))->response()->setStatusCode(201);
    }

    public function updateSettlementPolicy(UpdateSettlementPolicyRequest $request, SettlementPolicy $policy)
    {
        $this->requireAdmin($request);
        if (!(new PayoutPolicy())->update($request->user(), $policy)) {
            abort(403);
        }
        if ($policy->organizer_id !== null) {
            $this->assertNotOwnOrganizer($request, Organizer::findOrFail($policy->organizer_id));
        }
        if (! empty($request->validated()['organizer_id'])) {
            $this->assertNotOwnOrganizer($request, Organizer::findOrFail($request->validated()['organizer_id']));
        }
        $before = $policy->only(array_keys($request->validated()));
        $policy->update($request->validated());
        $this->auditPolicy('settlement_policy.updated', $policy, $request, [
            'before' => $before, 'after' => $request->validated(),
        ]);
        return new SettlementPolicyResource($policy->fresh());
    }

    public function export(Request $request)
    {
        $this->requireAdmin($request);
        $request->validate([
            'format' => ['nullable', 'in:json,csv'],
        ]);
        $perPage = min(max((int) $request->input('per_page', 100), 1), 500);
        $payouts = $this->filteredQuery($request)->paginate($perPage);
        try {
            app(\App\Features\Compliance\Services\AuditLogService::class)->log(
                'payout.export', 'payout', null,
                ['format' => $request->input('format') ?? 'json', 'row_count' => count($payouts->items()),
                 'total' => $payouts->total()],
                $request->user()?->id,
            );
        } catch (\Throwable) {
        }
        $filename = 'payouts_export_' . now()->format('Y_m_d_H_i_s') . '.csv';

        $rows = collect($payouts->items())->map(function (Payout $p) {
            return [
                'id' => $p->id,
                'organizer_id' => $p->organizer_id,
                'organizer' => $p->organizer?->displayName,
                'event_ids' => implode('|', $p->calculation?->event_ids ?? []),
                'status' => $p->status instanceof PayoutStatus ? $p->status->value : $p->status,
                'currency' => $p->currency,
                'gross_revenue' => (string) $p->gross_revenue,
                'refunds_deducted' => (string) $p->refunds_deducted,
                'net_revenue' => (string) $p->net_revenue,
                'platform_commission_amount' => (string) $p->platform_commission_amount,
                'payout_amount' => (string) $p->payout_amount,
                'payout_method' => $p->payout_method,
                'bank_account_last4' => $p->payoutMethod?->last4(),
                'gateway_reference' => $p->gateway_reference,
                'period_start' => $p->settlement_period_start_date?->toDateString(),
                'period_end' => $p->settlement_period_end_date?->toDateString(),
                'created_at' => $p->created_at?->toISO8601String(),
                'completed_at' => $p->completed_at?->toISO8601String(),
            ];
        });

        $csv = $this->toCsv($rows->all());
        if (($request->input('format') ?? 'json') === 'csv') {
            return response($csv, 200, [
                'Content-Type' => 'text/csv',
                'Content-Disposition' => 'attachment; filename="' . $filename . '"',
            ]);
        }

        return response()->json([
            'filename' => $filename,
            'count' => $payouts->total(),
            'csv' => $csv,
            'data' => PayoutResource::collection($payouts->items()),
            'meta' => [
                'current_page' => $payouts->currentPage(),
                'last_page' => $payouts->lastPage(),
                'per_page' => $payouts->perPage(),
                'total' => $payouts->total(),
            ],
        ]);
    }

    private function auditGenerate(Request $request, ?int $organizerId, $start, $end, bool $force): void
    {
        try {
            app(\App\Features\Compliance\Services\AuditLogService::class)->log(
                'payout.generate_requested', 'payout', null,
                ['organizer_id' => $organizerId, 'period_start' => $start->toISO8601String(),
                 'period_end' => $end->toISO8601String(), 'force' => $force],
                $request->user()?->id,
            );
        } catch (\Throwable) {
        }
    }

    private function auditPolicy(string $action, SettlementPolicy $policy, Request $request, array $changes): void
    {
        try {
            app(\App\Features\Compliance\Services\AuditLogService::class)->log(
                $action, 'settlement_policy', $policy->id,
                $changes + ['organizer_id' => $policy->organizer_id],
                $request->user()?->id,
            );
        } catch (\Throwable) {
        }
    }

    private function toCsv(array $rows): string
    {
        $header = ['id', 'organizer_id', 'organizer', 'event_ids', 'status', 'currency',
            'gross_revenue', 'refunds_deducted', 'net_revenue', 'platform_commission_amount',
            'payout_amount', 'payout_method', 'bank_account_last4', 'gateway_reference',
            'period_start', 'period_end', 'created_at', 'completed_at'];
        $escape = function ($value) {
            $text = $value === null ? '' : (string) $value;
            // Spreadsheet formula-injection guard.
            if (preg_match('/^\s*[=+\-@|]/', $text)) {
                $text = "'" . $text;
            }

            return '"' . str_replace('"', '""', $text) . '"';
        };
        $lines = [implode(',', $header)];
        foreach ($rows as $row) {
            $lines[] = implode(',', array_map(fn ($key) => $escape($row[$key] ?? null), $header));
        }

        return implode("\n", $lines) . "\n";
    }

    /** Admin self-dealing bar: no policy/baseline/manual settlement for own organizer. */
    private function assertNotOwnOrganizer(Request $request, Organizer $organizer): void
    {
        $ownerId = $organizer->user_id ?? $organizer->userId ?? null;
        if ($ownerId !== null && (string) $ownerId === (string) $request->user()?->id) {
            throw ValidationException::withMessages([
                'organizer_id' => ['You cannot manage settlement policy, baseline, or manual settlements for your own organizer account — another admin must do it.'],
            ]);
        }
    }

    /**
     * POST /admin/settlements/baseline {organizer_id, baseline_at, reason}
     * Move an organizer's historical cutoff (audited). Moving it back
     * makes older unsettled earnings eligible for the next run.
     */
    public function setBaseline(Request $request)
    {
        $this->requireAdmin($request);
        $validated = $request->validate([
            'organizer_id' => ['required', 'integer', 'exists:organizers,id'],
            'baseline_at' => ['required', 'date'],
            'reason' => ['required', 'string', 'min:10', 'max:1000'],
        ]);
        $this->assertNotOwnOrganizer($request, Organizer::findOrFail($validated['organizer_id']));
        $baseline = \App\Features\Payouts\Models\SettlementBaseline::updateOrCreate(
            ['organizer_id' => $validated['organizer_id']],
            [
                'baseline_at' => Carbon::parse($validated['baseline_at']),
                'source' => 'admin',
                'established_by' => $request->user()?->id,
                'reason' => $validated['reason'],
            ]
        );
        try {
            app(\App\Features\Compliance\Services\AuditLogService::class)->log(
                'payout.baseline_set', 'organizer', $validated['organizer_id'],
                ['baseline_at' => $baseline->baseline_at->toISO8601String(), 'reason' => $validated['reason']],
                $request->user()?->id,
            );
        } catch (\Throwable) {
        }

        return response()->json([
            'data' => [
                'organizer_id' => (int) $baseline->organizer_id,
                'baseline_at' => $baseline->baseline_at->toISO8601String(),
                'source' => $baseline->source,
            ],
        ]);
    }
}

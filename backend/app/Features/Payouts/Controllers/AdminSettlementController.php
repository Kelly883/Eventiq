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
    private function requireAdmin(Request $request): void
    {
        $user = $request->user();
        if (!$user || (!$user->hasRole('admin') && !$user->hasRole('super-admin'))) {
            abort(403, 'Only admins can access settlement management.');
        }
    }

    private function filteredQuery(Request $request)
    {
        $query = Payout::with(['calculation', 'organizer', 'settlementPolicy']);
        if ($request->filled('status')) {
            $query->where('status', $request->status);
        }
        if ($request->filled('organizer_id')) {
            $query->where('organizer_id', $request->organizer_id);
        }
        if ($request->filled('start_date')) {
            $query->where('created_at', '>=', $request->start_date . ' 00:00:00');
        }
        if ($request->filled('end_date')) {
            $query->where('created_at', '<=', $request->end_date . ' 23:59:59');
        }
        return $query->orderByDesc('created_at');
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

        $totals = Payout::totalsByStatus();
        $platformFee = Payout::where('status', PayoutStatus::Completed->value)
            ->sum('platform_commission_amount');

        $counts = [];
        foreach (PayoutStatus::cases() as $status) {
            $counts[$status->value] = $totals[$status->value]['count'] ?? 0;
        }

        return response()->json([
            'total_settled' => (float) ($totals['completed']['total'] ?? 0),
            'total_pending' => (float) ($totals['pending']['total'] ?? 0),
            'total_calculated' => (float) ($totals['calculated']['total'] ?? 0),
            'total_approved' => (float) ($totals['approved']['total'] ?? 0),
            'total_processing' => (float) ($totals['processing']['total'] ?? 0),
            'total_failed' => (float) ($totals['failed']['total'] ?? 0),
            'total_platform_fee' => (float) Money::normalize((string) $platformFee),
            'payout_counts' => $counts,
        ]);
    }

    /** Manual settlement: amounts computed from policy percentages. */
    public function store(StorePayoutRequest $request)
    {
        $this->requireAdmin($request);
        $validated = $request->validated();
        $organizer = Organizer::findOrFail($validated['organizer_id']);
        $policy = isset($validated['settlement_policy_id'])
            ? SettlementPolicy::findOrFail($validated['settlement_policy_id'])
            : SettlementPolicy::resolveFor($organizer);
        if (!$policy) {
            throw ValidationException::withMessages([
                'settlement_policy_id' => ['No active settlement policy for this organizer.'],
            ]);
        }

        $gross = Money::normalize((string) $validated['gross_revenue']);
        $refunds = Money::normalize((string) ($validated['refunds_deducted'] ?? 0));
        $net = Money::sub($gross, $refunds);
        $commission = Money::percent($net, $policy->platform_commission_percentage ?? 0);
        $processing = Money::percent($gross, $policy->processing_fee_percentage ?? 0);
        $tax = Money::percent($net, $policy->tax_withholding_percentage ?? 0);
        $amount = Money::sub(Money::sub(Money::sub($net, $commission), $processing), $tax);
        if (!Money::isPositive($amount)) {
            throw ValidationException::withMessages([
                'gross_revenue' => ['Computed payout amount is not positive.'],
            ]);
        }

        $payout = DB::transaction(function () use (
            $request, $validated, $organizer, $policy, $gross, $refunds, $net,
            $commission, $processing, $tax, $amount
        ) {
            $payout = new Payout([
                'organizer_id' => $organizer->id,
                'settlement_policy_id' => $policy->id,
                'settlement_period_start_date' => Carbon::parse($validated['settlement_period_start_date'])->startOfDay(),
                'settlement_period_end_date' => Carbon::parse($validated['settlement_period_end_date'])->endOfDay(),
                'currency' => $validated['currency'] ?? $organizer->currency ?? 'NGN',
                'payout_method' => $validated['payout_method'] ?? 'bank_transfer',
                'policy_snapshot' => $policy->snapshot(),
                'initiated_by' => $request->user()?->id,
            ]);
            $payout->forceFill([
                'gross_revenue' => $gross,
                'refunds_deducted' => $refunds,
                'net_revenue' => $net,
                'platform_commission_percentage' => $policy->platform_commission_percentage,
                'platform_commission_amount' => $commission,
                'processing_fee_percentage' => $policy->processing_fee_percentage,
                'processing_fee_amount' => $processing,
                'tax_withholding_percentage' => $policy->tax_withholding_percentage,
                'tax_withholding_amount' => $tax,
                'payout_amount' => $amount,
                'status' => PayoutStatus::Calculated,
                'calculated_at' => now(),
            ])->save();

            PayoutCalculation::create([
                'payout_id' => $payout->id,
                'organizer_id' => $organizer->id,
                'settlement_period_start_date' => $payout->settlement_period_start_date,
                'settlement_period_end_date' => $payout->settlement_period_end_date,
                'event_ids' => [],
                'order_ids' => [],
                'refund_request_ids' => [],
                'calculation_details' => [
                    'manual' => true,
                    'notes' => $validated['notes'] ?? null,
                    'gross_revenue' => $gross,
                    'refunds_deducted' => $refunds,
                    'net_revenue' => $net,
                    'platform_commission_amount' => $commission,
                    'processing_fee_amount' => $processing,
                    'tax_withholding_amount' => $tax,
                    'payout_amount' => $amount,
                    'currency' => $payout->currency,
                    'policy_snapshot' => $policy->snapshot(),
                ],
                'calculated_at' => now(),
                'calculated_by' => 'admin:' . $request->user()?->id,
                'calculated_by_user_id' => $request->user()?->id,
                'is_current' => true,
            ]);

            return $payout;
        });

        $payout->load(['calculation', 'organizer', 'settlementPolicy']);
        return (new PayoutResource($payout))->response()->setStatusCode(201);
    }

    public function approve(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        if (!(new PayoutPolicy())->approve($request->user(), $payout)) {
            abort(403);
        }
        try {
            $payout->markAsApproved($request->user()?->id);
        } catch (\RuntimeException $e) {
            throw ValidationException::withMessages(['payout' => [$e->getMessage()]]);
        }
        return new PayoutResource($payout->fresh());
    }

    public function reject(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        // Rejection of an unpaid settlement is cancellation.
        try {
            $payout->markAsCancelled($request->input('notes', 'Rejected by admin'));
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
        try {
            $payout = $transfers->process($payout, $request->user()?->id, $request->validated()['gateway'] ?? null);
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
        $payout->load(['calculation', 'organizer', 'settlementPolicy']);
        return new PayoutResource($payout);
    }

    public function retry(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        if (!$payout->canRetry()) {
            throw ValidationException::withMessages([
                'payout' => ['Payout is not retryable (status, retry limit, or backoff).'],
            ]);
        }
        ProcessOrganizerPayoutJob::dispatch($payout->id, $request->user()?->id);
        return response()->json(['message' => 'Retry dispatched.', 'data' => new PayoutResource($payout)]);
    }

    public function failPayout(Request $request, Payout $payout)
    {
        $this->requireAdmin($request);
        try {
            $payout->markAsFailed($request->input('notes', 'Marked failed by admin'));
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
            return response()->json([
                'created' => $result['created'],
                'skipped_reason' => $result['skipped_reason'],
                'data' => $result['payout'] ? new PayoutResource($result['payout']) : null,
            ]);
        }

        return response()->json([
            'period_start' => $start->toISO8601String(),
            'period_end' => $end->toISO8601String(),
            'results' => $settlements->generateForAll($start, $end, (bool) ($validated['force'] ?? false)),
        ]);
    }

    public function settlementPolicies(Request $request)
    {
        $this->requireAdmin($request);
        return SettlementPolicyResource::collection(
            SettlementPolicy::orderByDesc('created_at')->get()
        );
    }

    public function storeSettlementPolicy(UpdateSettlementPolicyRequest $request)
    {
        $this->requireAdmin($request);
        $policy = SettlementPolicy::create($request->validated());
        return (new SettlementPolicyResource($policy))->response()->setStatusCode(201);
    }

    public function updateSettlementPolicy(UpdateSettlementPolicyRequest $request, SettlementPolicy $policy)
    {
        $this->requireAdmin($request);
        if (!(new PayoutPolicy())->update($request->user(), $policy)) {
            abort(403);
        }
        $policy->update($request->validated());
        return new SettlementPolicyResource($policy->fresh());
    }

    public function export(Request $request)
    {
        $this->requireAdmin($request);
        $perPage = min(max((int) $request->input('per_page', 100), 1), 500);
        $payouts = $this->filteredQuery($request)->paginate($perPage);

        return response()->json([
            'filename' => 'payouts_export_' . now()->format('Y_m_d_H_i_s') . '.csv',
            'count' => $payouts->total(),
            'data' => PayoutResource::collection($payouts->items()),
            'meta' => [
                'current_page' => $payouts->currentPage(),
                'last_page' => $payouts->lastPage(),
                'per_page' => $payouts->perPage(),
                'total' => $payouts->total(),
            ],
        ]);
    }
}

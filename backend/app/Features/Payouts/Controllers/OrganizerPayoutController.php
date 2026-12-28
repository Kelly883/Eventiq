<?php

namespace App\Features\Payouts\Controllers;

use App\Http\Controllers\Controller;
use Illuminate\Http\Request;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Requests\ListPayoutsRequest;
use App\Features\Payouts\Resources\PayoutResource;
use App\Features\Payouts\Resources\PayoutCalculationResource;
use Illuminate\Support\Facades\Auth;
use Illuminate\Validation\ValidationException;

class OrganizerPayoutController extends Controller
{
    public function list(ListPayoutsRequest $request)
    {
        $user = $request->user();

        // The ListPayoutsRequest FormRequest already guarantees the caller is an
        // organiser or admin (401 via bearer, 403 via authorize(), 400 via rules).
        $query = Payout::query();

        // Scoping: anyone with an organizer profile sees only their
        // own payouts on this organizer surface — including a
        // dual-role admin+organizer (platform-wide data lives on
        // /admin/settlements). Only an admin with no organizer
        // profile sees all.
        $organizerId = $this->ownOrganizerId($user);
        if ($organizerId !== null) {
            $query->where('organizer_id', $organizerId);
        } elseif (! $user->isAdmin()) {
            return response()->json(['message' => 'Forbidden — organizer profile required'], 403);
        }

        // --- Filtering (every param is validated by ListPayoutsRequest) ---
        if ($request->filled('status')) {
            $query->where('status', $request->input('status'));
        }
        if ($request->filled('statuses')) {
            $query->whereIn('status', $request->input('statuses'));
        }
        if ($request->filled('currency')) {
            $query->where('currency', strtoupper($request->input('currency')));
        }
        if ($request->filled('event_id')) {
            $eventId = (int) $request->input('event_id');
            $query->whereExists(function ($sub) use ($eventId) {
                $sub->selectRaw('1')->from('payout_calculation_items')
                    ->join('payout_calculations', 'payout_calculations.id', '=', 'payout_calculation_items.payout_calculation_id')
                    ->whereColumn('payout_calculations.payout_id', 'payouts.id')
                    ->where('payout_calculation_items.event_id', $eventId);
            });
        }
        if ($request->filled('search')) {
            $like = \App\Support\LikeSearch::pattern(strtolower((string) $request->input('search')));
            $query->where(function ($q) use ($like) {
                $q->whereRaw("CAST(payouts.id AS TEXT) LIKE ? ESCAPE '!'", [$like])
                    ->orWhereRaw("LOWER(payouts.gateway_reference) LIKE ? ESCAPE '!'", [$like]);
            });
        }
        $query->with(['calculation', 'payoutMethod']);

        // IMPORTANT: use a plain range comparison (not whereDate) so the
        // predicate stays sargable and can leverage an index on created_at.
        // `whereDate('created_at', ...)` wraps the column in DATE(), which
        // defeats index usage and forces a full scan on large tables.
        if ($request->filled('start_date')) {
            $query->where('created_at', '>=', $request->input('start_date') . ' 00:00:00');
        }

        if ($request->filled('end_date')) {
            $query->where('created_at', '<=', $request->input('end_date') . ' 23:59:59');
        }

        // --- Sorting (validated; column is whitelisted to avoid injection) ---
        $sortBy = $request->input('sort_by', 'createdAt');
        $sortDir = $request->input('sort_dir', 'desc');
        $columns = [
            'createdAt' => 'created_at',
            'payoutAmount' => 'payout_amount',
            'grossRevenue' => 'gross_revenue',
            'status' => 'status',
        ];
        if ($request->filled('min_revenue')) {
            $query->where('gross_revenue', '>=', $request->input('min_revenue'));
        }
        if ($request->filled('max_revenue')) {
            $query->where('gross_revenue', '<=', $request->input('max_revenue'));
        }
        $query->orderBy($columns[$sortBy], $sortDir)->orderBy('id', $sortDir);

        // --- Pagination (default 50, hard cap 100, validated by the request) ---
        $perPage = $request->filled('limit')
            ? (int) $request->input('limit')
            : (int) $request->input('per_page', 50);
        $page = (int) $request->input('page', 1);

        $payouts = $query->paginate($perPage, ['*'], 'page', $page);

        // Audit trail (PRD step 156): who viewed payout history, with
        // the validated filter params only — never raw query input.
        app(\App\Features\Compliance\Services\AuditLogService::class)->log(
            'payout_list_viewed',
            'payout',
            $organizerId ?? $user->id,
            [
                'status' => $request->input('status'),
                'start_date' => $request->input('start_date'),
                'end_date' => $request->input('end_date'),
                'page' => $page,
                'limit' => $perPage,
                'total' => $payouts->total(),
            ],
            $user->id,
        );

        return PayoutResource::collection($payouts);
    }

    public function show(Request $request, Payout $payout)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        // Own payouts only on the organizer surface (dual-role
        // admin+organizer included); an admin with no organizer
        // profile may view any. Platform-wide access is
        // /admin/settlements.
        if (! $this->canAccessPayout($user, $payout)) {
            // PRD 265: 404, not 403 — do not confirm another organizer's payout exists.
            abort(404);
        }

                $payout->load(['organizer', 'calculation', 'payoutMethod']);

        return new PayoutResource($payout);
    }

    public function summary(Request $request)
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }
        $query = Payout::query();
        // Dual-role admin+organizer: own totals only (see list()).
        $organizerId = $this->ownOrganizerId($user);
        if ($organizerId !== null) {
            $query->where('organizer_id', $organizerId);
        } elseif (! $user->isAdmin()) {
            return response()->json(['message' => 'Forbidden — organizer profile required'], 403);
        }
        $request->validate(['currency' => ['nullable', 'string', 'size:3']]);
        $currency = strtoupper((string) $request->input('currency', $user->organizer?->currency ?? 'NGN'));

        $summary = app(\App\Features\Payouts\Services\PayoutSummaryService::class)
            ->summarize($query, $organizerId ? (int) $organizerId : null, $currency);
        // An unverified organizer's empty/held payouts need a clear
        // reason + CTA on the dashboard, not a silent zero. No
        // grandfathering: same verification rules for everyone.
        if ($user->organizer) {
            $summary['verification'] = app(
                \App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class
            )->statusPayload($user->organizer);
        }

        return response()->json($summary);
    }

    public function calculation(Request $request, Payout $payout)
    {
        $user = $request->user();
        if (!$user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }

        // Own payouts only on the organizer surface (dual-role
        // admin+organizer included); an admin with no organizer
        // profile may view any. Platform-wide access is
        // /admin/settlements.
        if (! $this->canAccessPayout($user, $payout)) {
            // PRD 265: 404, not 403 — do not confirm another organizer's payout exists.
            abort(404);
        }

        if (!$payout->calculation) {
            throw ValidationException::withMessages([
                'payout' => ['No calculation found for this payout.'],
            ]);
        }

        return new PayoutCalculationResource($payout->calculation);
    }

    /**
     * POST /api/organizer/payouts/{payout}/retry (PRD 210)
     *
     * Organizer-initiated retry of their own failed payout. Same
     * safety as the admin retry: Payout::canRetry() (failed status,
     * retry budget, backoff) gates dispatch, and the transfer job
     * claims the payout conditionally, so a double-click or a race
     * with an admin retry cannot double-pay.
     */
    public function retry(Request $request, Payout $payout)
    {
        $user = $request->user();
        if (! $user) {
            return response()->json(['message' => 'Unauthorized'], 401);
        }
        if (! $this->canAccessPayout($user, $payout)) {
            // PRD 265: 404, not 403 — do not confirm another organizer's payout exists.
            abort(404);
        }
        if (! $payout->canRetry()) {
            throw ValidationException::withMessages([
                'payout' => ['Payout is not retryable (status, retry limit, or backoff).'],
            ]);
        }

        // Pre-check the same gates the transfer job would hit, so a
        // blocked retry is an honest 422 now instead of a fake
        // "Retry dispatched" that fails silently in the queue.
        $block = $this->retryBlockReason($payout);
        if ($block !== null) {
            [$code, $message] = $block;

            return response()->json([
                'message' => $message,
                'error' => $code,
                'errors' => ['payout' => [$message]],
            ], 422);
        }

        app(\App\Features\Compliance\Services\AuditLogService::class)->log(
            'payout.retry_requested',
            'payout',
            $payout->id,
            ['retry_count' => $payout->retry_count, 'requested_by_organizer' => ! $user->isAdmin()],
            $user->id,
        );
        \App\Features\Payment\Jobs\ProcessOrganizerPayoutJob::dispatch($payout->id, $user->id);

        return response()->json([
            'message' => 'Retry dispatched.',
            'data' => new PayoutResource($payout->fresh()),
        ]);
    }

    /** Organizer profile id when the caller has one (dual-role included). */
    private function ownOrganizerId($user): ?int
    {
        return $user->organizer ? (int) $user->organizer->id : null;
    }

    private function canAccessPayout($user, Payout $payout): bool
    {
        $organizerId = $this->ownOrganizerId($user);
        if ($organizerId !== null) {
            return (string) $payout->organizer_id === (string) $organizerId;
        }

        return $user->isAdmin();
    }

    /**
     * Why a retry would be blocked before dispatch, mirroring
     * PayoutTransferService/PayoutService pre-checks: organizer
     * verification + fraud hold, payout method presence,
     * cooling-off, and required bank verification.
     *
     * @return array{0: string, 1: string}|null [error code, message]
     */
    private function retryBlockReason(Payout $payout): ?array
    {
        $organizer = $payout->organizer;
        if (! $organizer) {
            return ['payout_no_organizer', 'This payout has no organizer, so it cannot be retried. Contact support.'];
        }
        $reason = app(\App\Features\OrganizerOnboarding\Services\OrganizerVerificationService::class)
            ->payoutBlockReason($organizer, (int) round(((float) $payout->payout_amount) * 100));
        if ($reason === 'organizer_fraud_hold') {
            return [$reason, 'Payouts are paused while your account is under review. Contact support for help.'];
        }
        if ($reason === 'organizer_unverified') {
            return [$reason, 'Complete organizer verification (phone + bank account) before payouts can be sent.'];
        }
        if ($reason === 'payout_limit_exceeded_for_tier') {
            return [$reason, 'This payout exceeds your verification tier limit. Complete the next verification step (BVN/NIN, then business KYB) to unlock it.'];
        }
        if (in_array($reason, ['aml_hit', 'aml_review_pending', 'aml_screening_required'], true)) {
            return [$reason, 'Payouts are paused for compliance screening. Contact support for help.'];
        }
        $method = $payout->payoutMethod
            ?? \App\Features\Payment\Models\OrganizerPayoutMethod::where('organizer_id', $organizer->id)
                ->orderByDesc('is_default')->first();
        if (! $method) {
            return ['payout_no_method', 'Add a payout bank account in Payment Settings before retrying this payout.'];
        }
        if ($method->isCoolingOff()) {
            return ['payout_cooling_off', 'Your payout bank account recently changed, so payouts to it are paused until '
                .$method->payout_available_at->toDateTimeString().' (cooling-off).'];
        }
        if (config('payouts.require_verified_bank_account', false) && ! $method->isVerified()) {
            return ['payout_bank_unverified', 'Verify your payout bank account in Payment Settings before retrying this payout.'];
        }

        return null;
    }
}

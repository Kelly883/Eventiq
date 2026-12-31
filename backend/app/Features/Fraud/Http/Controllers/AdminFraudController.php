<?php

namespace App\Features\Fraud\Http\Controllers;

use App\Features\Fraud\Models\FraudEvent;
use App\Http\Controllers\Controller;
use App\Models\AuditLog;
use Illuminate\Database\QueryException;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;

/**
 * Admin fraud review API (bearer + role:admin via route middleware).
 *
 * Canonical contract:
 *   GET   /api/admin/fraud/alerts?search=&status=&risk_level=&page=&per_page=
 *   GET   /api/admin/fraud/alerts/{id}
 *   GET   /api/admin/fraud/stats
 *   PATCH /api/admin/fraud/alerts/{id}/review {action, note?}
 * Alert shape: FraudEvent::toAlertArray() — factors are always
 * [{code, label, points}] objects.
 *
 * Legacy flagged-transactions / transaction-details keep their old
 * response shapes for older dashboard builds.
 */
class AdminFraudController extends Controller
{
    /** Review action => resulting canonical status. */
    private const REVIEW_ACTIONS = [
        'approve' => 'approved',
        'reject' => 'rejected',
        'dismiss' => 'dismissed',
        'escalate' => 'escalated',
    ];

    /** Canonical statuses from which each action may be taken. */
    private const REVIEWABLE_FROM = ['pending', 'escalated', 'auto_blocked'];

    public function alerts(Request $request)
    {
        $validated = $request->validate([
            'search' => ['nullable', 'string', 'max:255'],
            'status' => ['nullable', 'string', 'in:' . implode(',', FraudEvent::STATUSES)],
            'risk_level' => ['nullable', 'string', 'in:low,medium,high,critical'],
            'start_date' => ['nullable', 'date_format:Y-m-d'],
            // Step 328: end before start is a 422, not a silently empty page.
            'end_date' => ['nullable', 'date_format:Y-m-d', 'after_or_equal:start_date'],
            'gateway' => ['nullable', 'string', 'max:64'],
            // PRD 202 reason filter: fraud_type vocabulary (FraudEvent::getReadableEventType).
            'reason' => ['nullable', 'string', 'in:duplicate_ticket_attempt,velocity_check_failed,payment_pattern_suspicious,device_fingerprint_mismatch,geolocation_anomaly,card_testing,high_risk_payment_method,duplicate_checkin,invalid_qr,manual_override'],
            // PRD 202: every table column is sortable (order ID, buyer
            // email and status included), not just amount/risk/date.
            'sort_by' => ['nullable', 'string', 'in:created_at,amount,risk_score,status,order_id,user_email'],
            'sort_order' => ['nullable', 'string', 'in:asc,desc'],
            'page' => ['nullable', 'integer', 'min:1'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
        ]);

        $query = FraudEvent::query()
            ->with(['user:id,name,email', 'order', 'reviewer:id,name']);
        $sortBy = $validated['sort_by'] ?? 'created_at';
        $sortOrder = $validated['sort_order'] ?? 'desc';
        $query->orderBy($sortBy, $sortOrder)->orderByDesc('id');
        if (! empty($validated['start_date'])) {
            $query->whereDate('created_at', '>=', $validated['start_date']);
        }
        if (! empty($validated['end_date'])) {
            $query->whereDate('created_at', '<=', $validated['end_date']);
        }
        if (! empty($validated['gateway'])) {
            $query->whereRaw('LOWER(payment_gateway) = LOWER(?)', [trim($validated['gateway'])]);
        }

        if (! empty($validated['reason'])) {
            $query->where('fraud_type', $validated['reason']);
        }

        if (! empty($validated['status'])) {
            $query->whereIn('status', FraudEvent::storedStatusesFor($validated['status']));
        }

        if (! empty($validated['risk_level'])) {
            [$min, $max] = FraudEvent::scoreRangeForRiskLevel($validated['risk_level']);
            $query->whereBetween('risk_score', [$min, $max]);
        }

        if (! empty($validated['search'])) {
            $search = trim($validated['search']);
            $like = \App\Support\LikeSearch::pattern(mb_strtolower($search));
            $query->where(function ($q) use ($search, $like) {
                // Case-insensitive substring match portable across PG/SQLite.
                $q->whereRaw("LOWER(payment_intent_id) LIKE ? ESCAPE '!'", [$like])
                    ->orWhereRaw("LOWER(user_email) LIKE ? ESCAPE '!'", [$like])
                    ->orWhereHas('user', function ($u) use ($like) {
                        $u->whereRaw("LOWER(email) LIKE ? ESCAPE '!'", [$like])
                            ->orWhereRaw("LOWER(name) LIKE ? ESCAPE '!'", [$like]);
                    })
                    ->orWhereHas('order', function ($o) use ($like) {
                        $o->whereRaw("LOWER(payment_intent_id) LIKE ? ESCAPE '!'", [$like]);
                    });
                if (Str::isUuid($search)) {
                    $q->orWhere('order_id', $search)->orWhere('id', $search);
                }
            });
        }

        $paginator = $query->paginate($validated['per_page'] ?? 25);

        return response()->json([
            'data' => collect($paginator->items())->map(fn (FraudEvent $e) => $e->toAlertArray())->values(),
            'meta' => [
                'current_page' => $paginator->currentPage(),
                'last_page' => $paginator->lastPage(),
                'per_page' => $paginator->perPage(),
                'total' => $paginator->total(),
            ],
        ]);
    }

    public function alert(string $id)
    {
        $event = $this->findAlert($id);
        if (! $event) {
            return response()->json(['message' => 'Fraud alert not found.'], 404);
        }

        return response()->json(['data' => $event->toAlertArray()]);
    }

    public function stats()
    {
        // One grouped query per dimension (was ~15 count queries).
        $counts = array_fill_keys(FraudEvent::STATUSES, 0);
        $total = 0;
        foreach (FraudEvent::query()->selectRaw('status, COUNT(*) as c')->groupBy('status')->get() as $row) {
            $canonical = FraudEvent::canonicalStatus($row->status);
            if (array_key_exists($canonical, $counts)) {
                $counts[$canonical] += (int) $row->c;
            }
            $total += (int) $row->c;
        }
        // Flagged = checks that raised or sustained a hold, over all checks.
        $flagged = $counts['pending'] + $counts['escalated'] + $counts['auto_blocked'] + $counts['rejected'];

        $byRiskLevel = ['low' => 0, 'medium' => 0, 'high' => 0, 'critical' => 0];
        $riskRows = FraudEvent::query()
            ->selectRaw('risk_score, COUNT(*) as c')
            ->groupBy('risk_score')->get();
        foreach ($riskRows as $row) {
            $byRiskLevel[FraudEvent::riskLevelForScore((int) round((float) $row->risk_score))] += (int) $row->c;
        }

        return response()->json([
            'data' => [
                'total_checks' => $total,
                'pending' => $counts['pending'],
                'approved' => $counts['approved'],
                'rejected' => $counts['rejected'],
                'dismissed' => $counts['dismissed'],
                'escalated' => $counts['escalated'],
                'auto_blocked' => $counts['auto_blocked'],
                'flagged_rate' => $total > 0 ? round($flagged / $total * 100, 2) : 0.0,
                'avg_risk_score' => $total > 0 ? round((float) FraudEvent::avg('risk_score'), 2) : 0.0,
                'by_risk_level' => $byRiskLevel,
                // PRD 202 header cards: flagged in the last 24 hours and
                // total blocked orders (auto-blocked checks sustain holds).
                'flagged_last_24h' => FraudEvent::where('created_at', '>=', now()->subDay())
                    ->whereIn('status', array_merge(
                        FraudEvent::storedStatusesFor('pending'),
                        FraudEvent::storedStatusesFor('escalated'),
                        FraudEvent::storedStatusesFor('auto_blocked'),
                        FraudEvent::storedStatusesFor('rejected'),
                    ))->count(),
                'blocked_orders' => $counts['auto_blocked'],
            ],
        ]);
    }

    /**
     * PATCH /api/admin/fraud/alerts/{id}/review
     *
     * Transitions: pending/escalated/auto_blocked --approve--> approved,
     * --reject--> rejected, --dismiss--> dismissed, --escalate--> escalated
     * (not from escalated). Approved/rejected/dismissed are terminal.
     * Approve/dismiss clear the holds that block check-in, delivery,
     * payout and refund (those paths block on FraudEvent::BLOCKING_STATUSES);
     * reject/escalate sustain them. Every review writes an audit log row.
     *
     * Autocommit essential path (prod 2026-12-29): the previous
     * DB::transaction + lockForUpdate shape died on the Neon pooler —
     * the locked select succeeded, then the UPDATE 500ed SQLSTATE
     * 25P02 "current transaction is aborted", same class as
     * publish/checkout/become-organizer. So: pre-read with no lock,
     * claim the transition with ONE conditional UPDATE keyed on the
     * exact stored status read (compare-and-swap: a concurrent
     * reviewer who already moved the alert makes the claim affect
     * 0 rows, and the loser gets the same 422 the locked version
     * produced), then insert the audit row as its own statement.
     * If the audit insert fails, the claim is compensated back to
     * the snapshot before the error surfaces, so a review never
     * lands unaudited. Transient pooler states where the statement
     * provably did not apply (25P02/40001/40P01/55P03) retry the
     * whole attempt after clearing the connection; ambiguous
     * connection-drop states are not retried for the claim.
     */
    public function review(Request $request, string $id)
    {
        $validated = $request->validate([
            'action' => ['required', 'string', 'in:' . implode(',', array_keys(self::REVIEW_ACTIONS))],
            'note' => ['nullable', 'string', 'max:2000'],
        ]);

        if (! Str::isUuid($id)) {
            return response()->json(['message' => 'Fraud alert not found.'], 404);
        }

        $admin = $request->user();
        $action = $validated['action'];
        $newStatus = self::REVIEW_ACTIONS[$action];

        // Pre-generated so an audit insert that committed but
        // reported an error is recognised on retry (duplicate key
        // = already audited), never double-audited.
        $auditId = (string) Str::uuid();
        $result = null;
        $invalidFrom = null;

        for ($attempt = 1; ; $attempt++) {
            try {
                // Autocommit pre-read, no lock (see docblock).
                $event = FraudEvent::whereKey($id)->first();
                if (! $event) {
                    return response()->json(['message' => 'Fraud alert not found.'], 404);
                }

                // Maker-checker / self-dealing: approve/dismiss
                // CLEAR the holds blocking check-in, delivery,
                // payout and refund — an admin must never clear a
                // fraud alert on their own account/order (by user
                // id or buyer email). Reject/escalate sustain the
                // hold and stay allowed.
                if (in_array($action, ['approve', 'dismiss'], true)) {
                    $own = ($event->user_id !== null && (string) $event->user_id === (string) $admin->id)
                        || ($event->user_email !== null && $admin->email !== null
                            && strcasecmp(trim($event->user_email), trim($admin->email)) === 0);
                    if ($own) {
                        return response()->json([
                            'message' => 'Cannot clear a fraud alert on your own account — a second admin must review it.',
                        ], 403);
                    }
                }

                $from = $event->canonicalStatusValue();
                $allowed = in_array($from, self::REVIEWABLE_FROM, true)
                    && ! ($action === 'escalate' && $from === 'escalated');
                if (! $allowed) {
                    $invalidFrom = $from;
                    break;
                }

                $snapshot = [
                    'status' => $event->status,
                    'reviewed_by' => $event->reviewed_by,
                    'reviewed_at' => $event->reviewed_at,
                    'review_notes' => $event->review_notes,
                    'escalated_at' => $event->escalated_at,
                    'resolution' => $event->resolution,
                    'updated_at' => $event->updated_at,
                ];
                $reviewedAt = now();
                $claim = [
                    'status' => $newStatus,
                    'reviewed_by' => $admin->id,
                    'reviewed_at' => $reviewedAt,
                    'review_notes' => $validated['note'] ?? $event->review_notes,
                    'escalated_at' => $action === 'escalate' ? $reviewedAt : $event->escalated_at,
                    'resolution' => $newStatus,
                ];

                // Single conditional UPDATE = the claim. Keyed on
                // the exact stored status (legacy 'flagged' etc.
                // included), so a concurrent review that already
                // transitioned the alert makes this affect 0 rows.
                $claimed = FraudEvent::whereKey($id)
                    ->where('status', $snapshot['status'])
                    ->update($claim);

                if ($claimed === 0) {
                    $fresh = FraudEvent::whereKey($id)->first();
                    if (! $fresh) {
                        return response()->json(['message' => 'Fraud alert not found.'], 404);
                    }
                    $invalidFrom = $fresh->canonicalStatusValue();
                    break;
                }

                try {
                    $audit = new AuditLog();
                    $audit->forceFill([
                        'id' => $auditId,
                        'user_id' => $admin->id,
                        'action' => 'fraud_review_' . $action,
                        'target_type' => 'fraud_event',
                        'target_id' => $event->id,
                        'status' => 'success',
                        'ip_address' => $request->ip(),
                        'description' => "Fraud alert {$from} -> {$newStatus} via {$action}",
                        'metadata' => [
                            'from_status' => $from,
                            'to_status' => $newStatus,
                            'note' => $validated['note'] ?? null,
                            'order_id' => $event->order_id,
                            'risk_score' => (int) round((float) $event->risk_score),
                        ],
                    ])->save();
                } catch (UniqueConstraintViolationException $uniqueError) {
                    // This review's audit row already landed (an
                    // earlier attempt committed it but saw an
                    // error): audited exactly once, proceed. The
                    // id is a fresh uuid, so a duplicate key is
                    // that row; only a clean "not exists" answer
                    // means an unrelated constraint fired.
                    try {
                        $alreadyAudited = AuditLog::whereKey($auditId)->exists();
                    } catch (\Throwable) {
                        $alreadyAudited = true;
                    }
                    if (! $alreadyAudited) {
                        throw $uniqueError;
                    }
                } catch (\Throwable $auditError) {
                    // Never leave a review unaudited: compensate
                    // the claim back to the snapshot (conditional
                    // on our own claim still being in place, so a
                    // later legitimate transition is not undone),
                    // then surface/retry the original error.
                    $reverted = false;
                    try {
                        \App\Support\AbortedConnectionGuard::clear('fraud_review.compensate');
                        $reverted = FraudEvent::whereKey($id)
                            ->where('status', $newStatus)
                            ->where('reviewed_by', $admin->id)
                            ->where('reviewed_at', $reviewedAt)
                            ->update($snapshot) > 0;
                    } catch (\Throwable $compensationError) {
                        Log::error('fraud_review.compensation_failed', [
                            'fraud_event_id' => $id,
                            'action' => $action,
                            'error' => $compensationError->getMessage(),
                        ]);
                    }
                    if (! $reverted) {
                        Log::error('fraud_review.audit_failed_claim_kept', [
                            'fraud_event_id' => $id,
                            'action' => $action,
                            'error' => $auditError->getMessage(),
                        ]);
                        // Do not let the retry loop re-read the
                        // now-terminal status and mask this as a
                        // 422: the claim stands, unaudited, and
                        // the admin must see the failure.
                        throw new \RuntimeException(
                            'Fraud review landed but its audit row could not be written.',
                            0,
                            $auditError
                        );
                    }
                    throw $auditError;
                }

                // Mass update fires no model events, so run the
                // FraudEventObserver's cache invalidation by hand.
                // Best-effort: the review has landed.
                try {
                    \App\Services\AdminDashboardCacheService::invalidateAlerts();
                } catch (\Throwable $cacheError) {
                    Log::warning('fraud_review.cache_invalidate_failed', [
                        'fraud_event_id' => $id,
                        'error' => $cacheError->getMessage(),
                    ]);
                }

                // Reflect the claim locally instead of re-reading:
                // a transient failure on a refresh here would
                // retry into the now-terminal status and 422 a
                // review that already landed and was audited.
                $result = $event->forceFill($claim + ['updated_at' => $reviewedAt]);
                $result->syncOriginal();
                break;
            } catch (QueryException $e) {
                $state = (string) ($e->errorInfo[0] ?? $e->getCode());
                // Only states where the failed statement provably
                // did not apply are safe to retry for the claim.
                if ($attempt >= 3 || ! in_array($state, ['25P02', '40001', '40P01', '55P03'], true)) {
                    throw $e;
                }
                Log::warning('fraud_review.retrying_pooler_state', [
                    'fraud_event_id' => $id,
                    'action' => $action,
                    'attempt' => $attempt,
                    'sqlstate' => $state,
                ]);
                \App\Support\AbortedConnectionGuard::clear('fraud_review.retry');
            }
        }

        if ($invalidFrom !== null) {
            return response()->json([
                'message' => "Cannot {$action} a fraud alert in status {$invalidFrom}.",
                'errors' => ['action' => ["Invalid transition: {$invalidFrom} -> {$newStatus}."]],
            ], 422);
        }

        $result->load(['user:id,name,email', 'order', 'reviewer:id,name']);

        // Organizer inbox: fraud review outcome for their event.
        // No attendee preference toggle governs this category.
        $organizerUserId = $result->event?->organizer?->user_id ?? $result->event?->user_id;
        if ($organizerUserId) {
            app(\App\Features\Notifications\Services\InboxNotificationService::class)->notify(
                (string) $organizerUserId,
                'fraud_review',
                'Fraud review update',
                'A flagged transaction for ' . ($result->event->title ?? 'your event')
                    . ' was reviewed: ' . $newStatus . '.',
                [
                    'fraud_event_id' => $result->id,
                    'event_id' => $result->event_id,
                    'status' => $newStatus,
                    'url' => $result->event_id ? '/organizer/events/' . $result->event_id : '/dashboard',
                ],
                dedupeKey: 'fraud_review:' . $result->id . ':' . $newStatus . ':'
                    . ($result->reviewed_at?->timestamp ?? now()->timestamp),
                category: 'fraud_review',
                push: false,
            );
        }

        return response()->json(['data' => $result->toAlertArray()]);
    }

    /**
     * POST /api/admin/fraud/review-transaction (PRD 275 literal path)
     * Body: { fraudEventId, decision: approve|reject|dismiss|escalate, notes? }
     * Delegates to review() so transitions, audit logging and holds
     * behave identically to the canonical PATCH endpoint.
     */
    public function reviewTransaction(Request $request)
    {
        $validated = $request->validate([
            'fraudEventId' => ['required', 'string'],
            'decision' => ['required', 'string', 'in:' . implode(',', array_keys(self::REVIEW_ACTIONS))],
            'notes' => ['nullable', 'string', 'max:2000'],
            'note' => ['nullable', 'string', 'max:2000'],
        ]);
        $request->merge([
            'action' => $validated['decision'],
            'note' => $validated['notes'] ?? $validated['note'] ?? null,
        ]);

        return $this->review($request, $validated['fraudEventId']);
    }

    private function findAlert(string $id): ?FraudEvent
    {
        // Non-UUID ids are a 404, never a database type error (PG uuid).
        if (! Str::isUuid($id)) {
            return null;
        }

        return FraudEvent::with(['user:id,name,email', 'order', 'reviewer:id,name'])
            ->whereKey($id)
            ->first();
    }

    // ------------------------------------------------------------------
    // Legacy endpoints (unchanged response shapes)
    // ------------------------------------------------------------------

    /**
     * GET /api/admin/fraud/flagged-transactions
     */
    public function flaggedTransactions(Request $request)
    {
        // PRD step 148 camelCase aliases accepted alongside snake_case.
        $validated = $request->validate([
            'risk_level' => ['nullable', 'string', 'in:low,medium,high,critical'],
            'riskLevel' => ['nullable', 'string', 'in:low,medium,high,critical'],
            'status' => ['nullable', 'string', 'in:flagged,reviewed,approved,rejected,auto_blocked,pending,dismissed,escalated,confirmed_fraud'],
            'per_page' => ['nullable', 'integer', 'min:1', 'max:100'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            'page' => ['nullable', 'integer', 'min:1'],
            'start_date' => ['nullable', 'date_format:Y-m-d'],
            'startDate' => ['nullable', 'date_format:Y-m-d'],
            'end_date' => ['nullable', 'date_format:Y-m-d'],
            'endDate' => ['nullable', 'date_format:Y-m-d'],
            'sort_by' => ['nullable', 'string', 'in:risk_score,created_at'],
            'sortBy' => ['nullable', 'string', 'in:riskScore,createdAt'],
            'sort_order' => ['nullable', 'string', 'in:asc,desc'],
            'sortOrder' => ['nullable', 'string', 'in:asc,desc'],
        ]);
        $validated['risk_level'] ??= $validated['riskLevel'] ?? null;
        $validated['start_date'] ??= $validated['startDate'] ?? null;
        $validated['end_date'] ??= $validated['endDate'] ?? null;

        // Step 328: end before start is a 422, not a silently empty page.
        // Checked after alias merge so snake/camel mixes are caught too
        // (a rule on end_date alone would miss startDate+end_date).
        if (! empty($validated['start_date']) && ! empty($validated['end_date'])
            && $validated['end_date'] < $validated['start_date']) {
            throw \Illuminate\Validation\ValidationException::withMessages([
                'end_date' => ['End date must be on or after the start date.'],
            ]);
        }

        $perPage = $validated['limit'] ?? $validated['per_page'] ?? 50;
        $sortColumn = match ($validated['sort_by'] ?? $validated['sortBy'] ?? null) {
            'risk_score', 'riskScore' => 'risk_score',
            default => 'created_at',
        };
        $sortDirection = $validated['sort_order'] ?? $validated['sortOrder'] ?? 'desc';

        $query = FraudEvent::query()
            ->with('user:id,name,email')
            ->orderBy($sortColumn, $sortDirection)
            ->orderByDesc('id');

        if (! empty($validated['risk_level'])) {
            [$min, $max] = FraudEvent::scoreRangeForRiskLevel($validated['risk_level']);
            $query->whereBetween('risk_score', [$min, $max]);
        }

        if (! empty($validated['reason'])) {
            $query->where('fraud_type', $validated['reason']);
        }

        if (! empty($validated['status'])) {
            $canonical = FraudEvent::canonicalStatus($validated['status']);
            $query->whereIn('status', FraudEvent::storedStatusesFor($canonical));
        }

        if (! empty($validated['start_date'])) {
            $query->whereDate('created_at', '>=', $validated['start_date']);
        }

        if (! empty($validated['end_date'])) {
            $query->whereDate('created_at', '<=', $validated['end_date']);
        }

        $page = $query->paginate($perPage);
        // risk_level is derived from score everywhere (one scale); legacy
        // rows may store a stale level inconsistent with their score.
        $page->getCollection()->each(fn (FraudEvent $e) => $e->risk_level = FraudEvent::riskLevelForScore((int) round((float) $e->risk_score)));

        return response()->json([
            'data' => $page,
            // PRD step 148 shape alongside the legacy paginator.
            'transactions' => collect($page->items())->map(fn (FraudEvent $e) => [
                'id' => $e->id,
                'orderId' => $e->order_id,
                'userId' => $e->user_id,
                'email' => $e->user_email ?? $e->user?->email,
                'amount' => $e->amount !== null ? (float) $e->amount : null,
                'riskScore' => (int) round((float) $e->risk_score),
                'riskLevel' => $e->risk_level,
                'detectionMethod' => $e->detection_method,
                'fraudFactors' => $e->fraud_factors,
                'status' => $e->status,
                'createdAt' => $e->created_at?->toIso8601String(),
                'reviewedBy' => $e->reviewed_by,
                'reviewedAt' => $e->reviewed_at?->toIso8601String(),
            ])->values(),
            'total' => $page->total(),
            'page' => $page->currentPage(),
            'limit' => $page->perPage(),
            'meta' => [
                'filters' => [
                    'risk_level' => $validated['risk_level'] ?? null,
                    'status' => $validated['status'] ?? null,
                    'start_date' => $validated['start_date'] ?? null,
                    'end_date' => $validated['end_date'] ?? null,
                ],
            ],
        ]);
    }

    /**
     * GET /api/admin/fraud/transaction-details/:fraudEventId
     */
    public function transactionDetails(string $fraudEventId)
    {
        if (! Str::isUuid($fraudEventId)) {
            return response()->json(['message' => 'Fraud event not found.'], 404);
        }

        $fraudEvent = FraudEvent::with(['user:id,name,email', 'order:id,status,total_amount'])
            ->where('id', $fraudEventId)
            ->first();

        if (! $fraudEvent) {
            return response()->json(['message' => 'Fraud event not found.'], 404);
        }

        $velocityMetrics = $fraudEvent->velocity_metrics;
        if ($velocityMetrics === null && $fraudEvent->user_id) {
            $orders = \App\Features\Checkout\Models\Order::where('user_id', $fraudEvent->user_id)
                ->whereNull('deleted_at');
            $velocityMetrics = [
                'orders_1h' => (clone $orders)->where('created_at', '>=', now()->subHour())->count(),
                'orders_24h' => (clone $orders)->where('created_at', '>=', now()->subDay())->count(),
                'total_spend_24h' => round((float) (clone $orders)
                    ->where('created_at', '>=', now()->subDay())
                    ->whereIn('status', ['completed', 'partially_refunded'])
                    ->sum('total_amount'), 2),
            ];
        }
        $duplicateTickets = [];
        if ($fraudEvent->ticket_id) {
            $ticket = \App\Features\Checkout\Models\Ticket::find($fraudEvent->ticket_id);
            if ($ticket && $ticket->qr_code_data) {
                $duplicateTickets = \App\Features\Checkout\Models\Ticket::where('ticket_tier_id', $ticket->ticket_tier_id)
                    ->where('qr_code_data', $ticket->qr_code_data)
                    ->where('status', 'valid')->whereKeyNot($ticket->id)
                    ->limit(50)->get(['id', 'ticket_id', 'user_id', 'event_id', 'status']);
            }
        }
        $payment = $fraudEvent->order_id
            ? \App\Features\Checkout\Models\Payment::where('order_id', $fraudEvent->order_id)
                ->latest('created_at')->first()
            : null;

        return response()->json([
            'data' => [
                'fraudEvent' => ['id' => $fraudEvent->id, 'status' => $fraudEvent->status],
                'user' => $fraudEvent->user,
                'order' => $fraudEvent->order,
                'payment' => $payment ? [
                    'id' => $payment->id,
                    'status' => $payment->status?->value ?? (string) $payment->status,
                    'amount' => (float) $payment->amount,
                    'currency' => $payment->currency,
                    'gateway' => $payment->gateway,
                ] : null,
                'velocityMetrics' => $velocityMetrics,
                'duplicateTickets' => $duplicateTickets,
                'id' => $fraudEvent->id,
                'user_id' => $fraudEvent->user_id,
                'risk_score' => $fraudEvent->risk_score,
                'risk_level' => FraudEvent::riskLevelForScore((int) round((float) $fraudEvent->risk_score)),
                'fraud_type' => $fraudEvent->fraud_type,
                'fraud_factors' => $fraudEvent->fraud_factors,
                'status' => $fraudEvent->status,
                'detection_method' => $fraudEvent->detection_method,
                'amount' => $fraudEvent->amount,
                'currency' => $fraudEvent->currency,
                'ip_address' => $fraudEvent->ip_address,
                'device_info' => $fraudEvent->device_info,
                'velocity_metrics' => $velocityMetrics,
                'duplicate_tickets' => $duplicateTickets,
                'payment_details' => $fraudEvent->payment_details,
                'created_at' => $fraudEvent->created_at,
                'updated_at' => $fraudEvent->updated_at,
            ],
        ]);
    }
}

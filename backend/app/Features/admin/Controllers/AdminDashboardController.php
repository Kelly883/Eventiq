<?php

namespace App\Features\admin\Controllers;

use App\Features\Analytics\Services\SalesAnalyticsService;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Compliance\Services\AuditLogService;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\admin\Support\PlatformSettings;
use App\Features\Payouts\Models\Payout;
use App\Features\Refunds\Models\RefundAppeal;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\User;
use App\Http\Controllers\Controller;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;

trait AlertHelpers
{
    private function getActionLabel(string $action): string
    {
        return match ($action) {
            'user_login' => 'User Login',
            'user_logout' => 'User Logout',
            'user_suspended' => 'User Suspended',
            'event_created' => 'Event Created',
            'event_approved' => 'Event Approved',
            'event_flagged' => 'Event Flagged',
            'event_cancelled' => 'Event Cancelled',
            'payment_processed' => 'Payment Processed',
            'payment_refunded' => 'Payment Refunded',
            'refund.requested' => 'Refund Requested',
            'refund_approved' => 'Refund Approved',
            'refund_rejected' => 'Refund Rejected',
            'payout_approved' => 'Payout Approved',
            'payout_rejected' => 'Payout Rejected',
            'ticket_checked_in' => 'Ticket Checked In',
            'ticket_voided' => 'Ticket Voided',
            'ticket.purged' => 'Ticket Purged',
            'fraud_flagged' => 'Fraud Flagged',
            'fraud_approved' => 'Fraud Approved',
            'admin_setting_changed' => 'Admin Setting Changed',
            'user_permission_changed' => 'User Permission Changed',
            'data_export_requested' => 'Data Export Requested',
            default => ucfirst(str_replace('_', ' ', $action)),
        };
    }

    private function getReadableEventType(string $fraudType): string
    {
        return match ($fraudType) {
            'duplicate_ticket_attempt' => 'Duplicate Ticket Attempt',
            'velocity_check_failed' => 'Velocity Check Failed',
            'payment_pattern_suspicious' => 'Suspicious Payment Pattern',
            'device_fingerprint_mismatch' => 'Device Fingerprint Mismatch',
            'geolocation_anomaly' => 'Geolocation Anomaly',
            'card_testing' => 'Card Testing',
            'high_risk_payment_method' => 'High Risk Payment Method',
            'duplicate_checkin' => 'Duplicate Check-in',
            'invalid_qr' => 'Invalid QR Code',
            'manual_override' => 'Manual Override',
            default => ucfirst(str_replace('_', ' ', $fraudType)),
        };
    }
}

class AdminDashboardController extends Controller
{
    use AlertHelpers;

    public function __construct(private AuditLogService $auditLogService)
    {
    }

    /**
     * GET /api/admin/dashboard
     * Legacy aggregate dashboard — kept for backward compatibility.
     */
    public function index(Request $request)
    {
        $now = now();
        $defaultCurrency = PlatformSettings::defaultCurrency();

        $analytics = app(SalesAnalyticsService::class);
        $revenueByCurrency = $analytics->totalsAcrossEvents(
            $analytics->aggregate(null, $analytics->allTimeRange())
        );
        $metrics = [
            // Net (gross minus refunds) in the platform default
            // currency. The old scalar summed successful payments
            // across currencies with no refund deduction.
            'total_revenue' => $this->netForCurrency($revenueByCurrency, $defaultCurrency),
            'revenue_currency' => $defaultCurrency,
            'revenue_by_currency' => $revenueByCurrency,
            'total_events' => Event::count(),
            'total_users' => User::count(),
            // Void/purged/cancelled tickets are not sold tickets.
            'total_tickets_sold' => Ticket::whereNotIn('status', ['void', 'purged', 'cancelled'])->count(),
            'payments_today' => (int) Payment::whereDate('created_at', $now->toDateString())->count(),
            'events_today' => (int) Event::whereDate('created_at', $now->toDateString())->count(),
            'users_today' => (int) User::whereDate('created_at', $now->toDateString())->count(),
        ];

        // Real pending payouts per currency (was hardcoded 0.0);
        // scalar is the default-currency figure.
        $pendingByCurrency = Payout::query()
            ->whereIn('status', ['pending', 'calculated', 'approved', 'processing'])
            ->selectRaw('currency, COALESCE(SUM(payout_amount),0) as total, COUNT(*) as count')
            ->groupBy('currency')
            ->get()
            ->mapWithKeys(fn ($row) => [
                strtoupper((string) ($row->currency ?: $defaultCurrency)) => [
                    'total' => number_format((float) $row->total, 2, '.', ''),
                    'count' => (int) $row->count,
                ],
            ])
            ->all();

        // Open disputes: charged-back payments + pending refund
        // appeals (there is no disputes table; was hardcoded 0).
        $openDisputes = (int) Payment::where('status', 'charged_back')->count()
            + (int) (\Illuminate\Support\Facades\Schema::hasTable('refund_appeals')
                ? RefundAppeal::where('status', 'pending')->count()
                : 0);

        $quickStats = [
            'pending_payouts' => (float) ($pendingByCurrency[$defaultCurrency]['total'] ?? 0),
            'pending_payouts_by_currency' => $pendingByCurrency,
            'open_disputes' => $openDisputes,
            'active_events' => (int) Event::where('status', 'published')->where('start_datetime', '>=', $now)->count(),
            'completed_events' => (int) Event::where('status', 'published')->where('end_datetime', '<', $now)->count(),
        ];

        // Exact trailing-7-days window (whereDate >= subDays(7)
        // stretched to ~8 calendar days).
        $activity = Payment::where('created_at', '>=', $now->copy()->subDays(7))
            ->orderByDesc('created_at')
            ->limit(30)
            ->get()
            ->map(fn (Payment $p) => [
                'id' => $p->id,
                'type' => 'payment',
                'status' => $p->status->value ?? $p->status,
                'amount' => (float) $p->amount,
                'currency' => $p->currency ?? $defaultCurrency,
                'user_id' => $p->user_id,
                'created_at' => $p->created_at->toDateTimeString(),
            ]);

        $alerts = [];
        // Exact trailing 24 hours, not "since yesterday's date".
        $recentFailed = Payment::where('status', 'failed')
            ->where('created_at', '>=', $now->copy()->subDay())
            ->count();
        if ($recentFailed > 0) {
            $alerts[] = ['type' => 'payment_failures', 'message' => "{$recentFailed} failed payments in the last 24 hours", 'severity' => 'warning'];
        }

        $this->auditLogService->log('admin.dashboard.viewed', 'dashboard', 'overview', [], $request->user()?->id);

        return response()->json([
            'metrics' => $metrics,
            'quickStats' => $quickStats,
            'activity' => $activity,
            'alerts' => $alerts,
        ]);
    }


    /**
     * GET /api/admin/dashboard/metrics
     * TS DashboardMetrics shape. Definitions:
     * - totalRevenue: successful payments in period (decimal string)
     * - activeEvents: published events not yet ended
     * - pendingApprovals: pending_review events awaiting approval + pending payouts
     * - flaggedTransactions: flagged events + flagged/auto-blocked fraud events
     * - failedPayouts: failed payouts in period
     * Trends compare the period against the immediately preceding one.
     */
    public function metrics(Request $request)
    {
        $validated = $request->validate([
            'period' => ['nullable', 'in:24h,7d,30d,all_time'],
            'start_date' => ['nullable', 'date_format:Y-m-d', 'required_with:end_date'],
            'end_date' => ['nullable', 'date_format:Y-m-d', 'required_with:start_date', 'after_or_equal:start_date'],
        ]);
        $period = $validated['period'] ?? '30d';
        [$startDate, $endDate] = $this->resolvePeriod($period);
        if (! empty($validated['start_date'])) {
            $period = 'custom';
            $startDate = Carbon::parse($validated['start_date'])->startOfDay();
            $endDate = Carbon::parse($validated['end_date'])->endOfDay();
            // Bounded custom range: an unbounded span makes every
            // aggregate scan the whole history and mints a fresh
            // cache entry per distinct range.
            if ($startDate->diffInDays($endDate) > 1096) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'end_date' => ['Custom range may not exceed 3 years.'],
                ]);
            }
        }
        $periodLength = max(1, $startDate->diffInSeconds($endDate));
        $prevStart = (clone $startDate)->subSeconds($periodLength);
        $prevEnd = (clone $startDate)->subSecond();
        $defaultCurrency = PlatformSettings::defaultCurrency();
        $analytics = app(SalesAnalyticsService::class);

        // Net revenue (gross minus refunds) per currency; the
        // scalar is the default currency only, never a
        // cross-currency sum.
        $netRevenue = function ($from, $to) use ($analytics, $defaultCurrency) {
            $totals = $analytics->totalsAcrossEvents($analytics->aggregate(
                null,
                $analytics->rangeBetween(
                    $from->copy()->setTimezone('UTC'),
                    $to->copy()->addSecond()->setTimezone('UTC')
                )
            ));

            return [$this->netForCurrency($totals, $defaultCurrency), $totals];
        };
        [$revenue, $revenueByCurrency] = $netRevenue($startDate, $endDate);
        [$prevRevenue] = $netRevenue($prevStart, $prevEnd);

        $eventsCreated = fn ($from, $to) => Event::whereBetween('created_at', [$from, $to])->count();
        $transactions = fn ($from, $to) => Payment::whereBetween('created_at', [$from, $to])->count();
        $direction = fn (float $current, float $previous) => $current > $previous ? 'up' : ($current < $previous ? 'down' : 'flat');

        return response()->json(['data' => [
            'period' => $period,
            'totalRevenue' => number_format($revenue, 2, '.', ''),
            'revenueCurrency' => $defaultCurrency,
            'revenue_by_currency' => $revenueByCurrency,
            'activeEvents' => (int) Event::where('status', 'published')
                ->where(function ($q) {
                    $q->where('end_datetime', '>=', now())
                        ->orWhere(function ($q2) {
                            $q2->whereNull('end_datetime')->where('start_datetime', '>=', now());
                        });
                })->count(),
            'pendingApprovals' => (int) Event::where('status', 'pending_review')->count()
                + (int) Payout::whereIn('status', ['pending', 'calculated'])->count(),
            'flaggedTransactions' => (int) Event::where('status', 'flagged')->count()
                + (int) FraudEvent::whereIn('status', FraudEvent::BLOCKING_STATUSES)->count(),
            'failedPayouts' => (int) Payout::where('status', 'failed')
                ->whereBetween('created_at', [$startDate, $endDate])->count(),
            'revenueTrend' => $direction($revenue, $prevRevenue),
            'eventsTrend' => $direction($eventsCreated($startDate, $endDate), $eventsCreated($prevStart, $prevEnd)),
            'transactionsTrend' => $direction($transactions($startDate, $endDate), $transactions($prevStart, $prevEnd)),
            'paymentVolume' => (int) $transactions($startDate, $endDate),
        ]]);
    }

    /**
     * GET /api/admin/dashboard/overview
     */
    public function overview(Request $request)
    {
        $validated = $request->validate([
            'period' => ['nullable', 'in:24h,7d,30d,all_time'],
            'start_date' => ['nullable', 'date_format:Y-m-d', 'required_with:end_date'],
            'end_date' => ['nullable', 'date_format:Y-m-d', 'required_with:start_date', 'after_or_equal:start_date'],
        ]);

        $period = $validated['period'] ?? '30d';
        [$startDate, $endDate] = $this->resolvePeriod($period);
        if (! empty($validated['start_date'])) {
            $period = 'custom';
            $startDate = Carbon::parse($validated['start_date'])->startOfDay();
            $endDate = Carbon::parse($validated['end_date'])->endOfDay();
            // Bounded custom range: an unbounded span makes every
            // aggregate scan the whole history and mints a fresh
            // cache entry per distinct range.
            if ($startDate->diffInDays($endDate) > 1096) {
                throw \Illuminate\Validation\ValidationException::withMessages([
                    'end_date' => ['Custom range may not exceed 3 years.'],
                ]);
            }
        }

        $cacheKey = 'admin.dashboard.overview.' . $period . '.' . $startDate->toDateString() . '.' . $endDate->toDateString();
        $metrics = Cache::remember($cacheKey, 120, function () use ($startDate, $endDate) {
            return $this->computeMetrics($startDate, $endDate);
        });

        $previousMetrics = Cache::remember(
            'admin.dashboard.overview.previous.' . $period . '.' . $startDate->toDateString() . '.' . $endDate->toDateString(),
            120,
            function () use ($startDate, $endDate) {
                $periodLength = $startDate->diffInSeconds($endDate);
                $prevStart = (clone $startDate)->subSeconds($periodLength);
                $prevEnd = (clone $startDate)->subSecond();
                return $this->computeMetrics($prevStart, $prevEnd);
            }
        );

        $trends = $this->buildTrends($metrics, $previousMetrics);

        $this->auditLogService->log('admin.dashboard.overview', 'dashboard', 'overview', ['period' => $period], auth()->id());

        // PRD step 157 flat fields (same definitions as /metrics),
        // additive alongside the established metrics/trends shape.
        $periodLength = max(1, $startDate->diffInSeconds($endDate));
        $prevStart = (clone $startDate)->subSeconds($periodLength);
        $prevEnd = (clone $startDate)->subSecond();
        $transactions = fn ($from, $to) => Payment::whereBetween('created_at', [$from, $to])->count();
        $txNow = $transactions($startDate, $endDate);
        $txPrev = $transactions($prevStart, $prevEnd);

        return response()->json([
            'success' => true,
            'period' => $period,
            'startDate' => $startDate->toIso8601String(),
            'endDate' => $endDate->toIso8601String(),
            'totalRevenue' => $metrics['revenue'],
            'activeEvents' => (int) Event::where('status', 'published')
                ->where(function ($q) {
                    $q->where('end_datetime', '>=', now())
                        ->orWhere(function ($q2) {
                            $q2->whereNull('end_datetime')->where('start_datetime', '>=', now());
                        });
                })->count(),
            'pendingApprovals' => (int) Event::where('status', 'pending_review')->count()
                + (int) Payout::whereIn('status', ['pending', 'calculated'])->count(),
            'flaggedTransactions' => (int) Event::where('status', 'flagged')->count()
                + (int) FraudEvent::whereIn('status', FraudEvent::BLOCKING_STATUSES)->count(),
            'failedPayouts' => $metrics['failedPayouts'],
            'revenueTrend' => $trends['revenue']['direction'],
            'eventsTrend' => $trends['eventsCreated']['direction'],
            'transactionsTrend' => $txNow > $txPrev ? 'up' : ($txNow < $txPrev ? 'down' : 'flat'),
            'paymentVolume' => (int) $txNow,
            'metrics' => $metrics,
            'trends' => $trends,
        ]);
    }

    /**
     * GET /api/admin/dashboard/activity-feed
     */
    public function activityFeed(Request $request)
    {
        $validated = $request->validate([
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            'offset' => ['nullable', 'integer', 'min:0', 'max:10000'],
            'action' => ['nullable', 'string', 'max:100'],
            'status' => ['nullable', 'in:success,failure,warning'],
        ]);

        $limit = (int) ($validated['limit'] ?? 20);
        $offset = (int) ($validated['offset'] ?? 0);

        $query = AuditLog::query()
            ->visibleTo($request->user())
            ->with('user:id,name')
            ->orderByDesc('created_at');

        if (!empty($validated['action'])) {
            $query->where('action', $validated['action']);
        }

        if (!empty($validated['status'])) {
            $query->where('status', $validated['status']);
        }

        $total = (clone $query)->count();
        $query->offset($offset)->limit($limit);
        $activities = $query->get()->map(fn (AuditLog $log) => [
            'id' => $log->id,
            'action' => $log->action,
            'description' => $log->getActionLabel(),
            'status' => $log->status,
            'user' => $log->user ? [
                'id' => $log->user->id,
                'name' => $log->user->name,
            ] : null,
            'targetType' => $log->target_type,
            'targetId' => $log->target_id,
            'ipAddress' => \App\Support\AuditSanitizer::maskIp($log->ip_address),
            'createdAt' => $log->created_at?->toIso8601String(),
            // PRD step 157 field names, additive.
            'performedBy' => $log->user?->name,
            'timestamp' => $log->created_at?->toIso8601String(),
        ]);

        $this->auditLogService->log('admin.dashboard.activity_feed', 'dashboard', 'activity_feed', $validated, auth()->id());

        return response()->json([
            'success' => true,
            'data' => $activities,
            'activities' => $activities,
            'total' => $total,
            'limit' => $limit,
            'offset' => $offset,
            'pagination' => [
                'total' => $total,
                'limit' => $limit,
                'offset' => $offset,
            ],
        ]);
    }

    /**
     * GET /api/admin/dashboard/alerts
     */
    public function alerts(Request $request)
    {
        $validated = $request->validate([
            'severity' => ['nullable', 'in:critical,warning,info'],
            'limit' => ['nullable', 'integer', 'min:1', 'max:100'],
            'offset' => ['nullable', 'integer', 'min:0', 'max:10000'],
        ]);

        $limit = (int) ($validated['limit'] ?? 50);
        $offset = (int) ($validated['offset'] ?? 0);
        $severityFilter = $validated['severity'] ?? null;

        $alerts = $this->buildAlerts($severityFilter, $limit, $offset, $request->user());

        $this->auditLogService->log('admin.dashboard.alerts', 'dashboard', 'alerts', ['severity' => $severityFilter], auth()->id());

        return response()->json([
            'success' => true,
            'data' => $alerts['items'],
            'alerts' => $alerts['items'],
            'total' => $alerts['total'],
            'pagination' => [
                'total' => $alerts['total'],
                'limit' => $limit,
                'offset' => $offset,
            ],
        ]);
    }

    /** Net figure for one currency from totalsAcrossEvents() list rows. */
    private function netForCurrency(array $totals, string $currency): float
    {
        foreach ($totals as $row) {
            if (strtoupper((string) ($row['currency'] ?? '')) === $currency) {
                return (float) ($row['net'] ?? 0);
            }
        }

        return 0.0;
    }

    private function resolvePeriod(string $period): array
    {
        $end = Carbon::now();

        return match ($period) {
            '24h' => [(clone $end)->subDay(), $end],
            '7d' => [(clone $end)->subDays(7), $end],
            '30d' => [(clone $end)->subDays(30), $end],
            'all_time' => [Carbon::createFromTimestamp(0), $end],
            default => [(clone $end)->subDays(30), $end],
        };
    }

    private function computeMetrics(Carbon $start, Carbon $end): array
    {
        $defaultCurrency = PlatformSettings::defaultCurrency();
        $analytics = app(SalesAnalyticsService::class);
        $revenueByCurrency = $analytics->totalsAcrossEvents($analytics->aggregate(
            null,
            $analytics->rangeBetween(
                $start->copy()->setTimezone('UTC'),
                $end->copy()->addSecond()->setTimezone('UTC')
            )
        ));
        // Net of refunds, default currency (was gross successful
        // payments summed across currencies).
        $revenue = $this->netForCurrency($revenueByCurrency, $defaultCurrency);

        $eventsCreated = Event::whereBetween('created_at', [$start, $end])->whereNull('deleted_at')->count();
        $usersRegistered = User::whereBetween('created_at', [$start, $end])->count();
        $ticketsSold = Ticket::whereBetween('created_at', [$start, $end])
            ->whereNotIn('status', ['void', 'purged', 'cancelled'])
            ->count();

        $completedPayoutsByCurrency = Payout::where('status', Payout::STATUS_COMPLETED)
            ->whereBetween('created_at', [$start, $end])
            ->selectRaw('currency, COALESCE(SUM(payout_amount),0) as total')
            ->groupBy('currency')
            ->get()
            ->mapWithKeys(fn ($row) => [
                strtoupper((string) ($row->currency ?: $defaultCurrency)) => number_format((float) $row->total, 2, '.', ''),
            ])
            ->all();

        $failedPayouts = Payout::where('status', Payout::STATUS_FAILED)
            ->whereBetween('created_at', [$start, $end])
            ->count();

        $failedPayments = Payment::where('status', 'failed')
            ->whereBetween('created_at', [$start, $end])
            ->count();

        return [
            'revenue' => $revenue,
            'revenueCurrency' => $defaultCurrency,
            'revenue_by_currency' => $revenueByCurrency,
            'eventsCreated' => (int) $eventsCreated,
            'usersRegistered' => (int) $usersRegistered,
            'ticketsSold' => (int) $ticketsSold,
            'completedPayouts' => (float) ($completedPayoutsByCurrency[$defaultCurrency] ?? 0),
            'completedPayoutsByCurrency' => $completedPayoutsByCurrency,
            'failedPayouts' => (int) $failedPayouts,
            'failedPayments' => (int) $failedPayments,
        ];
    }

    private function buildTrends(array $current, array $previous): array
    {
        return [
            'revenue' => $this->trend($current['revenue'], $previous['revenue']),
            'ticketsSold' => $this->trend($current['ticketsSold'], $previous['ticketsSold']),
            'eventsCreated' => $this->trend($current['eventsCreated'], $previous['eventsCreated']),
            'usersRegistered' => $this->trend($current['usersRegistered'], $previous['usersRegistered']),
            'completedPayouts' => $this->trend($current['completedPayouts'], $previous['completedPayouts']),
        ];
    }

    private function trend(float|int $current, float|int $previous): array
    {
        $current = (float) $current;
        $previous = (float) $previous;
        $delta = $current - $previous;
        $isNewMetric = $previous == 0 && $current > 0;

        if ($previous > 0) {
            $pct = round(($delta / $previous) * 100, 2);
        } elseif ($current > 0) {
            $pct = 100.0;
        } else {
            $pct = 0.0;
        }

        return [
            'direction' => $isNewMetric ? 'up' : ($pct > 0.01 ? 'up' : ($pct < -0.01 ? 'down' : 'flat')),
            'percentageChange' => $pct,
            'delta' => round($delta, 2),
            'newMetric' => $isNewMetric,
        ];
    }

    private function buildAlerts(?string $severityFilter, int $limit, int $offset, $viewer = null): array
    {
        $sql = "
            SELECT 
                id,
                type,
                severity,
                created_at,
                fraud_type,
                risk_level,
                risk_score,
                fraud_status,
                payout_amount,
                currency,
                failure_reason,
                retry_count,
                organizer_id,
                action,
                target_type,
                target_id,
                error_code,
                user_id,
                description,
                error_message
            FROM (
                SELECT 
                    CAST(id AS TEXT) as id,
                    'fraud' as type,
                    CASE risk_level WHEN 'high' THEN 'critical' WHEN 'medium' THEN 'warning' ELSE 'info' END as severity,
                    created_at,
                    fraud_type,
                    risk_level,
                    risk_score,
                    status as fraud_status,
                    NULL as payout_amount,
                    NULL as currency,
                    NULL as failure_reason,
                    NULL as retry_count,
                    NULL as organizer_id,
                    NULL as action,
                    NULL as target_type,
                    NULL as target_id,
                    NULL as error_code,
                    NULL as user_id,
                    NULL as description,
                    NULL as error_message
                FROM fraud_events
                WHERE status IN ('pending','flagged','reviewed','escalated','auto_blocked','rejected','confirmed_fraud')
                  AND created_at >= ?
                
                UNION ALL
                
                SELECT 
                    CAST(id AS TEXT) as id,
                    'payout_failure' as type,
                    'critical' as severity,
                    created_at,
                    NULL as fraud_type,
                    NULL as risk_level,
                    NULL as risk_score,
                    NULL as fraud_status,
                    payout_amount,
                    currency,
                    failure_reason,
                    retry_count,
                    CAST(organizer_id AS TEXT) as organizer_id,
                    NULL as action,
                    NULL as target_type,
                    NULL as target_id,
                    NULL as error_code,
                    NULL as user_id,
                    NULL as description,
                    NULL as error_message
                FROM payouts
                WHERE status = 'failed' AND created_at >= ?
                
                UNION ALL
                
                SELECT 
                    CAST(id AS TEXT) as id,
                    'audit_failure' as type,
                    CASE status WHEN 'failure' THEN 'critical' WHEN 'warning' THEN 'warning' ELSE 'info' END as severity,
                    created_at,
                    NULL as fraud_type,
                    NULL as risk_level,
                    NULL as risk_score,
                    NULL as fraud_status,
                    NULL as payout_amount,
                    NULL as currency,
                    NULL as failure_reason,
                    NULL as retry_count,
                    NULL as organizer_id,
                    action,
                    target_type,
                    CAST(target_id AS TEXT) as target_id,
                    error_code,
                    CAST(user_id AS TEXT) as user_id,
                    description,
                    error_message
                FROM audit_logs
                WHERE status IN ('failure', 'warning') AND created_at >= ?
                  AND deleted_at IS NULL
                  AND (? = 1 OR compliance_classification IN ('public', 'internal'))

                UNION ALL
                SELECT CAST(id AS TEXT), 'payment_failure', 'warning', created_at,
                    NULL, NULL, NULL, NULL, amount, currency, gateway_response_code,
                    NULL, CAST(organizer_id AS TEXT), NULL, NULL, CAST(order_id AS TEXT),
                    NULL, CAST(user_id AS TEXT), NULL, NULL
                FROM payments WHERE status = 'failed' AND created_at >= ?
                UNION ALL
                SELECT CAST(id AS TEXT), 'low_inventory', 'info', updated_at,
                    NULL, NULL, NULL, NULL, NULL, NULL, NULL,
                    (total_allocated - total_sold), CAST(event_id AS TEXT), NULL, NULL,
                    CAST(ticket_tier_id AS TEXT), NULL, NULL, NULL, NULL
                FROM ticket_inventory
                WHERE low_stock_threshold IS NOT NULL AND low_stock_threshold > 0
                  AND (total_allocated - total_sold) > 0
                  AND (total_allocated - total_sold) <= low_stock_threshold
            ) as alerts
        ";

        // Restricted/confidential audit failures only surface to
        // viewers allowed to see those rows (visibleTo parity).
        // Placeholder order: audit-visibility flag, then 24h payment-failure
        // window (payments has no retry counters; recent failures are the signal).
        // #66: 30-day window on fraud/payout/audit branches (payment
        // branch keeps 24h). Placeholder order follows the SQL above.
        $window30 = now()->subDays(30)->toDateTimeString();
        $bindings = [$window30, $window30, $window30,
            ($viewer && $viewer->canViewRestrictedAudit()) ? 1 : 0, now()->subDay()->toDateTimeString()];

        if ($severityFilter) {
            $sql .= " WHERE severity = ?";
            $bindings[] = $severityFilter;
        }

        $sql .= " ORDER BY 
            CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END,
            created_at DESC
            LIMIT ? OFFSET ?";

        $bindings[] = $limit;
        $bindings[] = $offset;

        $alerts = collect(DB::select($sql, $bindings))->map(function ($alert) {
            switch ($alert->type) {
                case 'fraud':
                    $message = $this->getReadableEventType($alert->fraud_type) . ' — Risk score: ' . number_format((float) $alert->risk_score, 2);
                    return [
                        'id' => (string) $alert->id,
                        'type' => 'fraud_spike',
                        'severity' => $alert->severity,
                        'title' => 'Fraud flagged',
                        'description' => $message,
                        'actionUrl' => '/admin/fraud/dashboard',
                        'timestamp' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'message' => $message,
                        'source' => 'fraud_events',
                        'createdAt' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'metadata' => [
                            'riskLevel' => $alert->risk_level,
                            'riskScore' => (float) $alert->risk_score,
                            'fraudType' => $alert->fraud_type,
                            'status' => $alert->fraud_status,
                        ],
                    ];
                case 'payout_failure':
                    $message = 'Payout ' . $alert->id . ' failed for organizer ' . $alert->organizer_id;
                    return [
                        'id' => (string) $alert->id,
                        'type' => 'payout_failure',
                        'severity' => 'critical',
                        'title' => 'Payout failed',
                        'description' => $message,
                        'actionUrl' => '/admin/settlements/dashboard',
                        'timestamp' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'message' => $message,
                        'source' => 'payouts',
                        'createdAt' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'metadata' => [
                            'payoutAmount' => (float) $alert->payout_amount,
                            'currency' => $alert->currency,
                            'failureReason' => $alert->failure_reason !== null
                                ? \App\Support\AuditSanitizer::sanitizeString((string) $alert->failure_reason) : null,
                            'retryCount' => (int) $alert->retry_count,
                        ],
                    ];
                case 'audit_failure':
                    $message = \App\Support\AuditSanitizer::sanitizeString(
                        ($alert->description ?: $this->getActionLabel($alert->action)) . ($alert->error_message ? ': ' . $alert->error_message : '')
                    );
                    return [
                        'id' => (string) $alert->id,
                        'type' => 'system_error',
                        'severity' => $alert->severity,
                        'title' => 'Audit failure',
                        'description' => $message,
                        'actionUrl' => '/admin/compliance/audit-logs',
                        'timestamp' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'message' => $message,
                        'source' => 'audit_logs',
                        'createdAt' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'metadata' => [
                            'action' => $alert->action,
                            'targetType' => $alert->target_type,
                            'targetId' => $alert->target_id,
                            'errorCode' => $alert->error_code,
                            'userId' => $alert->user_id,
                        ],
                    ];
                case 'payment_failure':
                    $message = 'Payment ' . $alert->id . ' failed'
                        . ($alert->failure_reason ? ' (' . $alert->failure_reason . ')' : '');
                    return [
                        'id' => (string) $alert->id, 'type' => 'payment_failure', 'severity' => 'warning',
                        'title' => 'Payment failed', 'description' => $message, 'actionUrl' => '/admin/payments',
                        'timestamp' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'message' => $message, 'source' => 'payments',
                        'createdAt' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'metadata' => ['amount' => (float) $alert->payout_amount, 'currency' => $alert->currency, 'orderId' => $alert->target_id],
                    ];
                case 'low_inventory':
                    $message = 'Only ' . (int) $alert->retry_count . ' ticket(s) left for event ' . $alert->organizer_id;
                    return [
                        'id' => (string) $alert->id, 'type' => 'low_inventory', 'severity' => 'info',
                        'title' => 'Low ticket inventory', 'description' => $message,
                        'actionUrl' => '/admin/events/' . $alert->organizer_id,
                        'timestamp' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'message' => $message, 'source' => 'ticket_inventory',
                        'createdAt' => $alert->created_at ? \Carbon\Carbon::parse($alert->created_at)->toIso8601String() : null,
                        'metadata' => ['eventId' => $alert->organizer_id, 'ticketTierId' => $alert->target_id, 'remaining' => (int) $alert->retry_count],
                    ];
            }
        });

        $countSql = "
            SELECT COUNT(*) as total FROM (
                SELECT 1 FROM fraud_events WHERE status IN ('pending','flagged','reviewed','escalated','auto_blocked','rejected','confirmed_fraud') AND created_at >= ?
                UNION ALL
                SELECT 1 FROM payouts WHERE status = 'failed' AND created_at >= ?
                UNION ALL
                SELECT 1 FROM audit_logs WHERE status IN ('failure', 'warning') AND created_at >= ? AND deleted_at IS NULL
                  AND (? = 1 OR compliance_classification IN ('public', 'internal'))
                UNION ALL
                SELECT 1 FROM payments WHERE status = 'failed' AND created_at >= ?
                UNION ALL
                SELECT 1 FROM ticket_inventory
                WHERE low_stock_threshold IS NOT NULL AND low_stock_threshold > 0
                  AND (total_allocated - total_sold) > 0
                  AND (total_allocated - total_sold) <= low_stock_threshold
            ) as count_alerts
        ";

        $countBindings = [$window30, $window30, $window30,
            ($viewer && $viewer->canViewRestrictedAudit()) ? 1 : 0, now()->subDay()->toDateTimeString()];
        if ($severityFilter) {
            // Re-run the count with the same severity filter logic
            $countSql = "
                SELECT COUNT(*) as total FROM (
                    SELECT 
                        CASE risk_level WHEN 'high' THEN 'critical' WHEN 'medium' THEN 'warning' ELSE 'info' END as severity
                    FROM fraud_events
                    WHERE status IN ('pending','flagged','reviewed','escalated','auto_blocked','rejected','confirmed_fraud') AND created_at >= ?
                    
                    UNION ALL
                    
                    SELECT 'critical' as severity
                    FROM payouts
                    WHERE status = 'failed' AND created_at >= ?
                    
                    UNION ALL
                    
                    SELECT 
                        CASE status WHEN 'failure' THEN 'critical' WHEN 'warning' THEN 'warning' ELSE 'info' END as severity
                    FROM audit_logs
                    WHERE status IN ('failure', 'warning') AND created_at >= ?
                      AND deleted_at IS NULL
                      AND (? = 1 OR compliance_classification IN ('public', 'internal'))
                    UNION ALL
                    SELECT 'warning' FROM payments WHERE status = 'failed' AND created_at >= ?
                    UNION ALL
                    SELECT 'info' FROM ticket_inventory
                    WHERE low_stock_threshold IS NOT NULL AND low_stock_threshold > 0
                      AND (total_allocated - total_sold) > 0
                      AND (total_allocated - total_sold) <= low_stock_threshold
                ) as count_alerts
                WHERE severity = ?
            ";
            $countBindings[] = $severityFilter;
        }

        $countResult = DB::select($countSql, $countBindings);
        $total = $countResult[0]->total ?? 0;

        return [
            'total' => (int) $total,
            'items' => $alerts,
        ];
    }
}

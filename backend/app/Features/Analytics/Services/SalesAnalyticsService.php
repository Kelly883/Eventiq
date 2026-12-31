<?php

namespace App\Features\Analytics\Services;

use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Orders-based sales analytics.
 *
 * Source of truth is orders / order_items / payments / refund_requests.
 * The analytics_sales_timeline and analytics_events_metrics tables are
 * never written by checkout, so they are not read here at all.
 *
 * Semantics
 * ---------
 * - Gross: orders in a paid status (completed, legacy paid,
 *   partially_refunded, refunded, chargeback — the last three were paid
 *   before money went back), dated by orders.created_at, amount
 *   orders.total_amount (checkout sets it to the sum of line items).
 *   Tickets sold come from order_items.quantity.
 * - Refunds: completed refund_requests, amount
 *   COALESCE(approved_amount, refund_amount), dated by completed_at
 *   (fallback updated_at) — i.e. the refund processed date, matching
 *   SettlementService. Gateway-initiated refunds that never created a
 *   refund_request are recovered from payments.refunded_amount (dated
 *   refunded_at, fallback updated_at), minus whatever completed
 *   refund_requests already cover for that payment/order, so the
 *   in-app path (which updates both) is never double-counted.
 *   Chargebacks (payments.status = charged_back) count the payment
 *   amount as a refund dated by payments.updated_at.
 * - Tickets refunded: distinct tickets linked to completed
 *   refund_requests in range, plus voided tickets on fully-refunded /
 *   charged-back residual payments with no refund_request.
 * - Currencies are never summed together; every aggregate is grouped
 *   by currency (order currency, falling back to the configured
 *   payment currency).
 * - Ranges are half-open [start, end) in UTC after timezone
 *   conversion, so adjacent ranges never double-count a boundary
 *   order. A date-only endDate covers that whole local day.
 */
class SalesAnalyticsService
{
    public const PAID_STATUSES = ['completed', 'paid', 'partially_refunded', 'refunded', 'chargeback'];

    public const MAX_RANGE_DAYS = 366;

    public const MAX_COMPARISON_EVENTS = 20;

    // ── Range parsing ────────────────────────────────────────────────

    /**
     * Parse startDate/endDate/timezone/interval query params.
     *
     * @return array{start_utc: Carbon, end_exclusive_utc: Carbon, start_date: string,
     *               end_date: string, timezone: string, interval: string}
     *
     * @throws ValidationException 422 on any invalid input.
     */
    public function parseRange(Request $request, ?string $defaultTimezone = null, bool $withInterval = true): array
    {
        $timezone = $request->query('timezone', $defaultTimezone ?: config('app.timezone', 'UTC'));
        if (!is_string($timezone) || !in_array($timezone, \DateTimeZone::listIdentifiers(), true)) {
            throw ValidationException::withMessages(['timezone' => 'The timezone must be a valid IANA timezone.']);
        }

        $interval = 'day';
        if ($withInterval) {
            $rawInterval = $request->query('interval', 'day');
            $interval = is_string($rawInterval)
                ? (['daily' => 'day', 'weekly' => 'week', 'monthly' => 'month'][$rawInterval] ?? $rawInterval)
                : '';
            if (!in_array($interval, ['day', 'week', 'month'], true)) {
                throw ValidationException::withMessages(['interval' => 'The interval must be day, week, or month.']);
            }
        }

        $startRaw = $request->query('startDate', $request->query('start_date'));
        $endRaw = $request->query('endDate', $request->query('end_date'));

        $start = $startRaw !== null && $startRaw !== '' ? $this->parseBound($startRaw, $timezone, 'startDate') : null;
        $end = $endRaw !== null && $endRaw !== '' ? $this->parseBound($endRaw, $timezone, 'endDate') : null;

        if ($start === null && $end === null) {
            $endDate = Carbon::now($timezone)->startOfDay();
            $startUtc = $endDate->copy()->subDays(29)->setTimezone('UTC');
            $endExclusiveUtc = $endDate->copy()->addDay()->setTimezone('UTC');
        } elseif ($start === null) {
            $endExclusiveUtc = $this->endExclusive($end, $timezone);
            $startUtc = $end['date_only']
                ? Carbon::parse($end['local_date'], $timezone)->subDays(29)->setTimezone('UTC')
                : $endExclusiveUtc->copy()->subDays(30);
        } elseif ($end === null) {
            $startUtc = $start['instant_utc'];
            $endExclusiveUtc = $start['date_only']
                ? Carbon::parse($start['local_date'], $timezone)->addDays(30)->setTimezone('UTC')
                : $startUtc->copy()->addDays(30);
        } else {
            $startUtc = $start['instant_utc'];
            $endExclusiveUtc = $this->endExclusive($end, $timezone);
        }

        if ($startUtc->gte($endExclusiveUtc)) {
            throw ValidationException::withMessages(['endDate' => 'The endDate must be on or after startDate.']);
        }
        if ($endExclusiveUtc->getTimestamp() - $startUtc->getTimestamp() > self::MAX_RANGE_DAYS * 86400) {
            throw ValidationException::withMessages([
                'endDate' => 'The date range must not exceed ' . self::MAX_RANGE_DAYS . ' days.',
            ]);
        }

        return [
            'start_utc' => $startUtc,
            'end_exclusive_utc' => $endExclusiveUtc,
            'start_date' => $startUtc->copy()->setTimezone($timezone)->format('Y-m-d'),
            'end_date' => $endExclusiveUtc->copy()->subMicrosecond()->setTimezone($timezone)->format('Y-m-d'),
            'timezone' => $timezone,
            'interval' => $interval,
        ];
    }

    /** Range array for internal callers (admin/dashboard) with known bounds. */
    public function rangeBetween(Carbon $startUtc, Carbon $endExclusiveUtc, string $timezone = 'UTC', string $interval = 'month'): array
    {
        return [
            'start_utc' => $startUtc->copy()->setTimezone('UTC'),
            'end_exclusive_utc' => $endExclusiveUtc->copy()->setTimezone('UTC'),
            'start_date' => $startUtc->copy()->setTimezone($timezone)->format('Y-m-d'),
            'end_date' => $endExclusiveUtc->copy()->subMicrosecond()->setTimezone($timezone)->format('Y-m-d'),
            'timezone' => $timezone,
            'interval' => $interval,
        ];
    }

    public function allTimeRange(): array
    {
        return $this->rangeBetween(Carbon::createFromTimestamp(0, 'UTC'), Carbon::now('UTC')->addDay());
    }

    /** Public range shape for responses. */
    public function rangePayload(array $range, bool $withInterval = true): array
    {
        $payload = [
            'start_date' => $range['start_date'],
            'end_date' => $range['end_date'],
            'timezone' => $range['timezone'],
        ];
        if ($withInterval) {
            $payload['interval'] = $range['interval'];
        }

        return $payload;
    }

    /**
     * @return array{instant_utc: Carbon, date_only: bool, local_date: ?string}
     */
    private function parseBound(mixed $raw, string $timezone, string $field): array
    {
        if (!is_string($raw) && !is_numeric($raw)) {
            throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
        }
        $value = trim((string) $raw);

        if (preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $value, $m)) {
            if (!checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
                throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
            }
            $local = Carbon::createFromFormat('!Y-m-d', $value, $timezone);

            return ['instant_utc' => $local->copy()->setTimezone('UTC'), 'date_only' => true, 'local_date' => $value];
        }

        // ISO datetime, with or without offset. Offsets are honoured,
        // never stripped; naive values are read in the requested timezone.
        if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,6}))?)?(Z|[+-]\d{2}:?\d{2})?$/', $value, $m)) {
            throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
        }
        if (!checkdate((int) $m[2], (int) $m[3], (int) $m[1])
            || (int) $m[4] > 23 || (int) $m[5] > 59 || (isset($m[6]) && $m[6] !== '' && (int) $m[6] > 60)) {
            throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
        }

        $offset = $m[8] ?? '';
        if ($offset === 'Z') {
            $offset = '+00:00';
        } elseif (preg_match('/^([+-]\d{2})(\d{2})$/', $offset, $om)) {
            $offset = $om[1] . ':' . $om[2];
        }
        $seconds = isset($m[6]) && $m[6] !== '' ? $m[6] : '00';
        $fraction = isset($m[7]) && $m[7] !== '' ? '.' . str_pad($m[7], 6, '0') : '';
        $normalized = "{$m[1]}-{$m[2]}-{$m[3]} {$m[4]}:{$m[5]}:{$seconds}{$fraction}{$offset}";

        try {
            $instant = $offset !== ''
                ? Carbon::parse($normalized)
                : Carbon::parse($normalized, $timezone);
        } catch (\Throwable) {
            throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
        }

        return ['instant_utc' => $instant->setTimezone('UTC'), 'date_only' => false, 'local_date' => null];
    }

    private function endExclusive(array $end, string $timezone): Carbon
    {
        if ($end['date_only']) {
            // Whole local day, DST-aware.
            return Carbon::parse($end['local_date'], $timezone)->addDay()->setTimezone('UTC');
        }

        // Datetime end is an inclusive instant; half-open internally.
        return $end['instant_utc']->copy()->addMicrosecond();
    }

    // ── Aggregation ──────────────────────────────────────────────────

    /**
     * Aggregate sales for the given events (null = all events, admin).
     * $eventIds may be an id list OR a query builder selecting event
     * ids (subquery scope): dashboard overview passes its organizer
     * event query so no unbounded id list is plucked into PHP / an
     * IN list. $groupAcrossEvents collapses totals/timeline/tiers
     * to one row per currency/bucket (event_id 0) for callers that
     * only need cross-event sums, instead of one row per event.
     *
     * @param  int[]|\Illuminate\Database\Query\Builder|\Illuminate\Database\Eloquent\Builder|null  $eventIds
     * @return array{totals: array, timeline: array, tiers: array}
     *         Keyed internally; use the *For() formatters for output.
     */
    public function aggregate(mixed $eventIds, array $range, ?string $interval = null, ?int $tierId = null, bool $groupAcrossEvents = false): array
    {
        $interval ??= $range['interval'];
        $totals = [];
        $timeline = [];
        $tiers = [];

        $this->collectOrderGross($eventIds, $range, $interval, $totals, $timeline, $tierId, $groupAcrossEvents);
        $this->collectOrderItems($eventIds, $range, $interval, $totals, $timeline, $tiers, $tierId, $groupAcrossEvents);
        $this->collectRefundRequests($eventIds, $range, $interval, $totals, $timeline, $tiers, $tierId, $groupAcrossEvents);
        $this->collectResidualPaymentRefunds($eventIds, $range, $interval, $totals, $timeline, $tiers, $tierId, $groupAcrossEvents);

        return ['totals' => $totals, 'timeline' => $timeline, 'tiers' => $tiers];
    }

    /** SQL expression for the event grouping key. */
    private function eventGroupExpr(string $column, bool $groupAcrossEvents): string
    {
        // '0 + 0', not '0': Postgres reads a bare integer in GROUP BY
        // as a select-list ordinal (position 0 is an error there).
        return $groupAcrossEvents ? '0 + 0' : $column;
    }

    private function collectOrderGross(mixed $eventIds, array $range, string $interval, array &$totals, array &$timeline, ?int $tierId = null, bool $groupAcrossEvents = false): void
    {
        [$bucketExpr, $bucketBindings] = $this->bucketExpression('orders.created_at', $interval, $range['timezone']);
        $currencyExpr = $this->currencyExpression('orders.currency');
        $eventExpr = $this->eventGroupExpr('orders.event_id', $groupAcrossEvents);

        $rows = DB::table('orders')
            // PRD 225 tier filter: gross is that tier's line-item total
            // (order total would include other tiers), orders distinct.
            ->when($tierId !== null, fn ($q) => $q
                ->join('order_items', 'order_items.order_id', '=', 'orders.id')
                ->where('order_items.ticket_tier_id', $tierId))
            ->when($eventIds !== null, fn ($q) => $q->whereIn('orders.event_id', $eventIds))
            ->whereIn('orders.status', self::PAID_STATUSES)
            ->where('orders.created_at', '>=', $this->dbTime($range['start_utc']))
            ->where('orders.created_at', '<', $this->dbTime($range['end_exclusive_utc']))
            ->selectRaw("{$eventExpr} as event_id")
            ->selectRaw("{$bucketExpr} as bucket", $bucketBindings)
            ->selectRaw("{$currencyExpr} as currency")
            ->selectRaw($tierId !== null
                ? 'COALESCE(SUM(order_items.quantity * order_items.unit_price), 0) as gross'
                : 'COALESCE(SUM(orders.total_amount), 0) as gross')
            ->selectRaw($tierId !== null ? 'COUNT(DISTINCT orders.id) as orders_count' : 'COUNT(*) as orders_count')
            // Group by expression, not alias: Postgres resolves an
            // ambiguous GROUP BY name to the input column, not the alias.
            ->groupByRaw($eventExpr)
            ->groupByRaw($bucketExpr, $bucketBindings)
            ->groupByRaw($currencyExpr)
            ->get();

        foreach ($rows as $row) {
            $bucket = $this->normalizeBucket($row->bucket, $range['timezone'], $interval);
            $this->addTo($totals, $this->key($row->event_id, $row->currency), [
                'event_id' => (int) $row->event_id, 'currency' => $row->currency,
                'gross' => (float) $row->gross, 'orders' => (int) $row->orders_count,
            ]);
            $this->addTo($timeline, $this->key($row->event_id, $bucket, $row->currency), [
                'event_id' => (int) $row->event_id, 'bucket' => $bucket, 'currency' => $row->currency,
                'gross' => (float) $row->gross,
            ]);
        }
    }

    private function collectOrderItems(mixed $eventIds, array $range, string $interval, array &$totals, array &$timeline, array &$tiers, ?int $tierId = null, bool $groupAcrossEvents = false): void
    {
        $eventExpr = $this->eventGroupExpr('orders.event_id', $groupAcrossEvents);
        $base = fn () => DB::table('order_items')
            ->join('orders', 'orders.id', '=', 'order_items.order_id')
            ->when($eventIds !== null, fn ($q) => $q->whereIn('orders.event_id', $eventIds))
            ->when($tierId !== null, fn ($q) => $q->where('order_items.ticket_tier_id', $tierId))
            ->whereIn('orders.status', self::PAID_STATUSES)
            ->where('orders.created_at', '>=', $this->dbTime($range['start_utc']))
            ->where('orders.created_at', '<', $this->dbTime($range['end_exclusive_utc']));

        $currencyExpr = $this->currencyExpression('orders.currency');

        // Tickets sold per timeline bucket.
        [$bucketExpr, $bucketBindings] = $this->bucketExpression('orders.created_at', $interval, $range['timezone']);
        $rows = $base()
            ->selectRaw("{$eventExpr} as event_id")
            ->selectRaw("{$bucketExpr} as bucket", $bucketBindings)
            ->selectRaw("{$currencyExpr} as currency")
            ->selectRaw('COALESCE(SUM(order_items.quantity), 0) as tickets_sold')
            ->groupByRaw($eventExpr)
            ->groupByRaw($bucketExpr, $bucketBindings)
            ->groupByRaw($currencyExpr)
            ->get();

        foreach ($rows as $row) {
            $bucket = $this->normalizeBucket($row->bucket, $range['timezone'], $interval);
            $this->addTo($totals, $this->key($row->event_id, $row->currency), [
                'event_id' => (int) $row->event_id, 'currency' => $row->currency,
                'tickets_sold' => (int) $row->tickets_sold,
            ]);
            $this->addTo($timeline, $this->key($row->event_id, $bucket, $row->currency), [
                'event_id' => (int) $row->event_id, 'bucket' => $bucket, 'currency' => $row->currency,
                'tickets_sold' => (int) $row->tickets_sold,
            ]);
        }

        // Tier breakdown. LEFT JOIN keeps soft-deleted tiers' names.
        $rows = $base()
            ->leftJoin('ticket_tiers', 'ticket_tiers.id', '=', 'order_items.ticket_tier_id')
            ->selectRaw("{$eventExpr} as event_id")
            ->selectRaw('order_items.ticket_tier_id as tier_id')
            ->selectRaw("COALESCE(ticket_tiers.name, 'Unknown tier') as tier_name")
            ->selectRaw("{$currencyExpr} as currency")
            ->selectRaw('COALESCE(SUM(order_items.quantity), 0) as tickets_sold')
            ->selectRaw('COALESCE(SUM(order_items.quantity * order_items.unit_price), 0) as gross')
            ->groupByRaw($eventExpr)
            ->groupBy('order_items.ticket_tier_id', 'ticket_tiers.name')
            ->groupByRaw($currencyExpr)
            ->get();

        foreach ($rows as $row) {
            $this->addTo($tiers, $this->key($row->event_id, $row->tier_id, $row->currency), [
                'event_id' => (int) $row->event_id,
                'tier_id' => $row->tier_id !== null ? (int) $row->tier_id : null,
                'name' => $row->tier_name, 'currency' => $row->currency,
                'gross' => (float) $row->gross, 'tickets_sold' => (int) $row->tickets_sold,
            ]);
        }
    }

    private function collectRefundRequests(mixed $eventIds, array $range, string $interval, array &$totals, array &$timeline, array &$tiers, ?int $tierId = null, bool $groupAcrossEvents = false): void
    {
        $dateExpr = 'COALESCE(refund_requests.completed_at, refund_requests.updated_at)';
        $amountExpr = 'COALESCE(refund_requests.approved_amount, refund_requests.refund_amount, 0)';
        $eventExpr = 'COALESCE(refund_requests.event_id, orders.event_id)';
        $groupExpr = $this->eventGroupExpr($eventExpr, $groupAcrossEvents);
        $currencyExpr = $this->currencyExpression('COALESCE(refund_requests.currency, orders.currency)');

        $base = function () use ($eventIds, $range, $dateExpr, $eventExpr, $tierId) {
            $query = DB::table('refund_requests')
                ->leftJoin('orders', 'orders.id', '=', 'refund_requests.order_id')
                ->where('refund_requests.status', 'completed')
                ->whereNull('refund_requests.deleted_at')
                ->whereRaw("{$dateExpr} >= ?", [$this->dbTime($range['start_utc'])])
                ->whereRaw("{$dateExpr} < ?", [$this->dbTime($range['end_exclusive_utc'])]);
            if (is_array($eventIds)) {
                $placeholders = implode(',', array_fill(0, count($eventIds), '?'));
                $query->whereRaw("{$eventExpr} IN ({$placeholders})", $eventIds);
            } elseif ($eventIds !== null) {
                // Subquery scope (dashboard event query): embed its
                // SQL + bindings instead of an unbounded IN list.
                $sub = $eventIds instanceof \Illuminate\Database\Eloquent\Builder
                    ? clone $eventIds->getQuery() : clone $eventIds;
                $query->whereRaw("{$eventExpr} IN ({$sub->toSql()})", $sub->getBindings());
            } else {
                $query->whereRaw("{$eventExpr} IS NOT NULL");
            }
            if ($tierId !== null) {
                // Only refunds of tickets in the filtered tier count.
                $query->join('tickets as tier_tickets', 'tier_tickets.id', '=', 'refund_requests.ticket_id')
                    ->where('tier_tickets.ticket_tier_id', $tierId);
            }

            return $query;
        };

        [$bucketExpr, $bucketBindings] = $this->bucketExpression($dateExpr, $interval, $range['timezone']);
        $rows = $base()
            ->selectRaw("{$groupExpr} as event_id")
            ->selectRaw("{$bucketExpr} as bucket", $bucketBindings)
            ->selectRaw("{$currencyExpr} as currency")
            ->selectRaw("COALESCE(SUM({$amountExpr}), 0) as refunds")
            ->selectRaw('COUNT(DISTINCT refund_requests.ticket_id) as tickets_refunded')
            ->groupByRaw($groupExpr)
            ->groupByRaw($bucketExpr, $bucketBindings)
            ->groupByRaw($currencyExpr)
            ->get();

        foreach ($rows as $row) {
            $bucket = $this->normalizeBucket($row->bucket, $range['timezone'], $interval);
            $this->addTo($totals, $this->key($row->event_id, $row->currency), [
                'event_id' => (int) $row->event_id, 'currency' => $row->currency,
                'refunds' => (float) $row->refunds, 'tickets_refunded' => (int) $row->tickets_refunded,
            ]);
            $this->addTo($timeline, $this->key($row->event_id, $bucket, $row->currency), [
                'event_id' => (int) $row->event_id, 'bucket' => $bucket, 'currency' => $row->currency,
                'refunds' => (float) $row->refunds, 'tickets_refunded' => (int) $row->tickets_refunded,
            ]);
        }

        // Tier attribution via the refunded ticket.
        $rows = $base()
            ->leftJoin('tickets', 'tickets.id', '=', 'refund_requests.ticket_id')
            ->leftJoin('ticket_tiers', 'ticket_tiers.id', '=', 'tickets.ticket_tier_id')
            ->selectRaw("{$groupExpr} as event_id")
            ->selectRaw('tickets.ticket_tier_id as tier_id')
            ->selectRaw("COALESCE(ticket_tiers.name, 'Unknown tier') as tier_name")
            ->selectRaw("{$currencyExpr} as currency")
            ->selectRaw("COALESCE(SUM({$amountExpr}), 0) as refunds")
            ->selectRaw('COUNT(DISTINCT refund_requests.ticket_id) as tickets_refunded')
            ->groupByRaw($groupExpr)
            ->groupBy('tickets.ticket_tier_id', 'ticket_tiers.name')
            ->groupByRaw($currencyExpr)
            ->get();

        foreach ($rows as $row) {
            if ($row->tier_id === null) {
                continue; // unattributable to a tier; still in totals/timeline
            }
            $this->addTo($tiers, $this->key($row->event_id, $row->tier_id, $row->currency), [
                'event_id' => (int) $row->event_id, 'tier_id' => (int) $row->tier_id,
                'name' => $row->tier_name, 'currency' => $row->currency,
                'refunds' => (float) $row->refunds, 'tickets_refunded' => (int) $row->tickets_refunded,
            ]);
        }
    }

    /**
     * Gateway-initiated refunds / chargebacks recorded only on payments.
     * Residual = payment refund counter minus completed refund_requests
     * already counted, so the in-app path is never double-counted.
     */
    private function collectResidualPaymentRefunds(mixed $eventIds, array $range, string $interval, array &$totals, array &$timeline, array &$tiers, ?int $tierId = null, bool $groupAcrossEvents = false): void
    {
        $eventExpr = $this->eventGroupExpr('orders.event_id', $groupAcrossEvents);
        $covered = '(SELECT COALESCE(SUM(COALESCE(rr.approved_amount, rr.refund_amount, 0)), 0)
            FROM refund_requests rr
            WHERE rr.status = \'completed\' AND rr.deleted_at IS NULL
              AND (rr.payment_id = payments.id
                   OR (rr.payment_id IS NULL AND rr.order_id = payments.order_id)))';

        $rows = DB::table('payments')
            ->join('orders', 'orders.id', '=', 'payments.order_id')
            ->leftJoin('tickets', 'tickets.id', '=', 'payments.ticket_id')
            ->leftJoin('ticket_tiers', 'ticket_tiers.id', '=', 'tickets.ticket_tier_id')
            ->when($eventIds !== null, fn ($q) => $q->whereIn('orders.event_id', $eventIds))
            ->when($tierId !== null, fn ($q) => $q->where('tickets.ticket_tier_id', $tierId))
            ->where(function ($q) use ($range) {
                $q->where(function ($q) use ($range) {
                    $q->whereIn('payments.status', ['refunded', 'partially_refunded'])
                        ->where('payments.refunded_amount', '>', 0)
                        ->whereRaw('COALESCE(payments.refunded_at, payments.updated_at) >= ?', [$this->dbTime($range['start_utc'])])
                        ->whereRaw('COALESCE(payments.refunded_at, payments.updated_at) < ?', [$this->dbTime($range['end_exclusive_utc'])]);
                })->orWhere(function ($q) use ($range) {
                    $q->where('payments.status', 'charged_back')
                        ->where('payments.updated_at', '>=', $this->dbTime($range['start_utc']))
                        ->where('payments.updated_at', '<', $this->dbTime($range['end_exclusive_utc']));
                });
            })
            ->selectRaw("payments.id as payment_id, payments.order_id as order_id, {$eventExpr} as event_id")
            ->selectRaw('payments.status as payment_status, payments.amount as amount')
            ->selectRaw('COALESCE(payments.refunded_amount, 0) as refunded_amount')
            ->selectRaw('COALESCE(payments.refunded_at, payments.updated_at) as refunded_at')
            ->selectRaw('payments.is_fully_refunded as is_fully_refunded')
            ->selectRaw($this->currencyExpression('COALESCE(payments.currency, orders.currency)') . ' as currency')
            ->selectRaw('tickets.ticket_tier_id as tier_id')
            ->selectRaw("COALESCE(ticket_tiers.name, 'Unknown tier') as tier_name")
            ->selectRaw("{$covered} as covered_amount")
            ->get();

        $residuals = [];
        foreach ($rows as $row) {
            $recorded = $row->payment_status === 'charged_back' ? (float) $row->amount : (float) $row->refunded_amount;
            $residual = round($recorded - (float) $row->covered_amount, 2);
            if ($residual <= 0.004) {
                continue;
            }
            $bucket = $this->bucketForInstant(Carbon::parse($row->refunded_at, 'UTC'), $range['timezone'], $interval);
            $residuals[] = ['row' => $row, 'amount' => $residual, 'bucket' => $bucket];

            $this->addTo($totals, $this->key($row->event_id, $row->currency), [
                'event_id' => (int) $row->event_id, 'currency' => $row->currency, 'refunds' => $residual,
            ]);
            $this->addTo($timeline, $this->key($row->event_id, $bucket, $row->currency), [
                'event_id' => (int) $row->event_id, 'bucket' => $bucket, 'currency' => $row->currency,
                'refunds' => $residual,
            ]);
            if ($row->tier_id !== null) {
                $this->addTo($tiers, $this->key($row->event_id, $row->tier_id, $row->currency), [
                    'event_id' => (int) $row->event_id, 'tier_id' => (int) $row->tier_id,
                    'name' => $row->tier_name, 'currency' => $row->currency, 'refunds' => $residual,
                ]);
            }
        }

        // Voided tickets on fully-refunded / charged-back residual
        // payments, excluding tickets already counted via refund_requests.
        $fullOrderIds = collect($residuals)
            ->filter(fn ($r) => $r['row']->payment_status === 'charged_back' || $r['row']->is_fully_refunded)
            ->map(fn ($r) => $r['row']->order_id)
            ->unique()->values()->all();
        if ($fullOrderIds === []) {
            return;
        }

        $ticketRows = DB::table('tickets')
            ->leftJoin('ticket_tiers', 'ticket_tiers.id', '=', 'tickets.ticket_tier_id')
            ->whereIn('tickets.order_id', $fullOrderIds)
            ->when($tierId !== null, fn ($q) => $q->where('tickets.ticket_tier_id', $tierId))
            ->whereIn('tickets.refund_status', ['refunded', 'fully_refunded', 'charged_back'])
            ->whereNotExists(function ($q) {
                $q->select(DB::raw(1))->from('refund_requests')
                    ->whereColumn('refund_requests.ticket_id', 'tickets.id')
                    ->where('refund_requests.status', 'completed')
                    ->whereNull('refund_requests.deleted_at');
            })
            ->selectRaw('tickets.order_id as order_id, '.($groupAcrossEvents ? '0' : 'tickets.event_id').' as event_id')
            ->selectRaw('tickets.ticket_tier_id as tier_id')
            ->selectRaw("COALESCE(ticket_tiers.name, 'Unknown tier') as tier_name")
            ->selectRaw('COUNT(*) as tickets_refunded')
            ->groupBy('tickets.order_id', 'tickets.event_id', 'tickets.ticket_tier_id', 'ticket_tiers.name')
            ->get();

        $byOrder = collect($residuals)->keyBy(fn ($r) => $r['row']->order_id);
        foreach ($ticketRows as $row) {
            $residual = $byOrder->get($row->order_id);
            if (!$residual) {
                continue;
            }
            $currency = $residual['row']->currency;
            $bucket = $residual['bucket'];
            $count = (int) $row->tickets_refunded;
            $this->addTo($totals, $this->key($row->event_id, $currency), [
                'event_id' => (int) $row->event_id, 'currency' => $currency, 'tickets_refunded' => $count,
            ]);
            $this->addTo($timeline, $this->key($row->event_id, $bucket, $currency), [
                'event_id' => (int) $row->event_id, 'bucket' => $bucket, 'currency' => $currency,
                'tickets_refunded' => $count,
            ]);
            if ($row->tier_id !== null) {
                $this->addTo($tiers, $this->key($row->event_id, $row->tier_id, $currency), [
                    'event_id' => (int) $row->event_id, 'tier_id' => (int) $row->tier_id,
                    'name' => $row->tier_name, 'currency' => $currency, 'tickets_refunded' => $count,
                ]);
            }
        }
    }

    // ── Detailed breakdowns ──────────────────────────────────────────

    public function breakdowns(int $eventId, array $range): array
    {
        $currencyExpr = $this->currencyExpression('orders.currency');

        $byStatus = DB::table('orders')
            ->where('orders.event_id', $eventId)
            ->where('orders.created_at', '>=', $this->dbTime($range['start_utc']))
            ->where('orders.created_at', '<', $this->dbTime($range['end_exclusive_utc']))
            ->selectRaw('orders.status as status')
            ->selectRaw("{$currencyExpr} as currency")
            ->selectRaw('COUNT(*) as orders_count')
            ->selectRaw('COALESCE(SUM(orders.total_amount), 0) as gross')
            ->groupBy('orders.status')
            ->groupByRaw($currencyExpr)
            ->orderBy('orders.status')->orderBy('currency')
            ->get()
            ->map(fn ($row) => [
                'status' => $row->status,
                'orders' => (int) $row->orders_count,
                'gross' => $this->money($row->gross),
                'currency' => $row->currency,
            ])->values()->all();

        $paymentCurrencyExpr = $this->currencyExpression('COALESCE(payments.currency, orders.currency)');
        $methodExpr = "COALESCE(NULLIF(TRIM(payments.payment_method), ''), NULLIF(TRIM(payments.gateway), ''), 'unknown')";
        $byMethod = DB::table('payments')
            ->join('orders', 'orders.id', '=', 'payments.order_id')
            ->where('orders.event_id', $eventId)
            ->whereIn('payments.status', ['success', 'refunded', 'partially_refunded', 'charged_back'])
            ->whereRaw('COALESCE(payments.paid_at, payments.created_at) >= ?', [$this->dbTime($range['start_utc'])])
            ->whereRaw('COALESCE(payments.paid_at, payments.created_at) < ?', [$this->dbTime($range['end_exclusive_utc'])])
            ->selectRaw("{$methodExpr} as method")
            ->selectRaw("{$paymentCurrencyExpr} as currency")
            ->selectRaw('COUNT(DISTINCT payments.order_id) as orders_count')
            ->selectRaw('COALESCE(SUM(payments.amount), 0) as gross')
            ->groupByRaw($methodExpr)
            ->groupByRaw($paymentCurrencyExpr)
            ->orderBy('method')->orderBy('currency')
            ->get()
            ->map(fn ($row) => [
                'method' => $row->method,
                'orders' => (int) $row->orders_count,
                'gross' => $this->money($row->gross),
                'currency' => $row->currency,
            ])->values()->all();

        return ['by_status' => $byStatus, 'by_payment_method' => $byMethod];
    }

    /**
     * Step 197 detailed-analytics tabs, all from real order data:
     * transactions (latest orders in range), funnel (placed -> paid ->
     * tickets issued -> checked in), cohorts (repeat vs first-time
     * buyers for this organizer), pricing (per-tier price/capacity/
     * sell-through/revenue) and channels (payment gateway attribution;
     * no UTM/referrer is captured anywhere in checkout, so marketing
     * attribution honestly cannot be shown).
     */
    public function detailedTabs(int $eventId, ?int $organizerId, array $range, int $transactionsPage = 1, int $transactionsPerPage = 50, ?int $tierId = null): array
    {
        $start = $this->dbTime($range['start_utc']);
        $end = $this->dbTime($range['end_exclusive_utc']);
        $currencyExpr = $this->currencyExpression('orders.currency');
        $inRange = fn ($q, string $column = 'orders.created_at') => $q
            ->where($column, '>=', $start)->where($column, '<', $end);

        $transactionsPage = max(1, $transactionsPage);
        $transactionsPerPage = max(1, min(100, $transactionsPerPage));
        $txBase = fn () => $inRange(DB::table('orders')->where('orders.event_id', $eventId))
            ->when($tierId !== null, fn ($q) => $q->whereExists(function ($sub) use ($tierId) {
                $sub->select(DB::raw(1))->from('order_items as tier_items')
                    ->whereColumn('tier_items.order_id', 'orders.id')
                    ->where('tier_items.ticket_tier_id', $tierId);
            }));
        $transactionsTotal = $txBase()->count();
        $transactions = $txBase()
            ->leftJoin('order_items', 'order_items.order_id', '=', 'orders.id')
            ->when($tierId !== null, fn ($q) => $q->where('order_items.ticket_tier_id', $tierId))
            ->selectRaw('orders.id as id')
            ->selectRaw('orders.created_at as created_at')
            ->selectRaw('orders.status as status')
            ->selectRaw("{$currencyExpr} as currency")
            ->selectRaw('orders.total_amount as total_amount')
            ->selectRaw("COALESCE(NULLIF(TRIM(orders.payment_gateway), ''), 'unknown') as gateway")
            ->selectRaw('COALESCE(SUM(order_items.quantity), 0) as tickets')
            ->groupBy('orders.id', 'orders.created_at', 'orders.status', 'orders.total_amount', 'orders.payment_gateway')
            ->groupByRaw($currencyExpr)
            ->orderByDesc('orders.created_at')->orderByDesc('orders.id')
            ->forPage($transactionsPage, $transactionsPerPage)->get()
            ->map(fn ($row) => [
                'id' => $row->id,
                'created_at' => $row->created_at,
                'status' => $row->status,
                'currency' => $row->currency,
                'total' => $this->money($row->total_amount ?? 0),
                'gateway' => $row->gateway,
                'tickets' => (int) $row->tickets,
            ])->values()->all();

        $placed = $transactionsTotal;
        $paid = $inRange(DB::table('orders')->where('orders.event_id', $eventId)
            ->whereIn('orders.status', self::PAID_STATUSES))->count();
        $issued = DB::table('tickets')->where('tickets.event_id', $eventId)
            ->where('tickets.created_at', '>=', $start)->where('tickets.created_at', '<', $end)
            ->count();
        $checkedIn = DB::table('tickets')->where('tickets.event_id', $eventId)
            ->where('tickets.created_at', '>=', $start)->where('tickets.created_at', '<', $end)
            ->where(function ($q) {
                $q->where('tickets.checked_in', true)->orWhere('tickets.status', 'checked_in');
            })->count();
        $funnel = [
            ['stage' => 'Orders placed', 'count' => $placed],
            ['stage' => 'Orders paid', 'count' => $paid],
            ['stage' => 'Tickets issued', 'count' => $issued],
            ['stage' => 'Tickets checked in', 'count' => $checkedIn],
        ];

        // Cohorts: distinct paid buyers in range; repeat = paid order
        // for any of this organizer's events before the range start.
        // Computed entirely in SQL: plucking every distinct buyer
        // into PHP and building one placeholder per buyer made one
        // analytics request load the whole cohort into memory.
        $buyerExpr = "COALESCE(CAST(orders.user_id AS TEXT), LOWER(TRIM(orders.billing_email)))";
        $buyerCount = (int) $inRange(DB::table('orders')->where('orders.event_id', $eventId)
            ->whereIn('orders.status', self::PAID_STATUSES))
            ->whereRaw("{$buyerExpr} IS NOT NULL")
            ->selectRaw("COUNT(DISTINCT {$buyerExpr}) as buyers")
            ->value('buyers');
        $repeat = 0;
        if ($organizerId !== null && $buyerCount > 0) {
            $priorBuyerExpr = "COALESCE(CAST(prior_orders.user_id AS TEXT), LOWER(TRIM(prior_orders.billing_email)))";
            $repeat = (int) $inRange(DB::table('orders')->where('orders.event_id', $eventId)
                ->whereIn('orders.status', self::PAID_STATUSES))
                ->whereRaw("{$buyerExpr} IS NOT NULL")
                ->whereExists(function ($sub) use ($organizerId, $start, $buyerExpr, $priorBuyerExpr) {
                    $sub->select(DB::raw(1))
                        ->from('orders as prior_orders')
                        ->join('events as prior_events', 'prior_events.id', '=', 'prior_orders.event_id')
                        ->where('prior_events.organizer_id', $organizerId)
                        ->whereIn('prior_orders.status', self::PAID_STATUSES)
                        ->where('prior_orders.created_at', '<', $start)
                        ->whereRaw("{$priorBuyerExpr} = {$buyerExpr}");
                })
                ->selectRaw("COUNT(DISTINCT {$buyerExpr}) as repeat_buyers")
                ->value('repeat_buyers');
        }
        $cohorts = [
            'buyers' => $buyerCount,
            'repeat_buyers' => $repeat,
            'first_time_buyers' => max(0, $buyerCount - $repeat),
        ];

        $pricing = DB::table('ticket_tiers')
            ->where('ticket_tiers.event_id', $eventId)
            ->leftJoin('order_items', 'order_items.ticket_tier_id', '=', 'ticket_tiers.id')
            ->leftJoin('orders', function ($join) use ($start, $end) {
                $join->on('orders.id', '=', 'order_items.order_id')
                    ->whereIn('orders.status', self::PAID_STATUSES)
                    ->where('orders.created_at', '>=', $start)
                    ->where('orders.created_at', '<', $end);
            })
            ->selectRaw('ticket_tiers.id as tier_id')
            ->selectRaw('ticket_tiers.name as name')
            ->selectRaw('ticket_tiers.price as price')
            ->selectRaw('ticket_tiers.quantity as capacity')
            ->selectRaw('ticket_tiers.sold_count as sold_count')
            ->selectRaw('COALESCE(SUM(CASE WHEN orders.id IS NOT NULL THEN order_items.quantity ELSE 0 END), 0) as tickets_sold')
            ->selectRaw('COALESCE(SUM(CASE WHEN orders.id IS NOT NULL THEN order_items.quantity * order_items.unit_price ELSE 0 END), 0) as revenue')
            ->groupBy('ticket_tiers.id', 'ticket_tiers.name', 'ticket_tiers.price', 'ticket_tiers.quantity', 'ticket_tiers.sold_count')
            ->orderBy('ticket_tiers.name')->get()
            ->map(fn ($row) => [
                'tier_id' => (int) $row->tier_id,
                'name' => $row->name,
                'price' => $this->money($row->price ?? 0),
                'capacity' => $row->capacity !== null ? (int) $row->capacity : null,
                'sold_count' => (int) ($row->sold_count ?? 0),
                'tickets_sold' => (int) $row->tickets_sold,
                'revenue' => $this->money($row->revenue ?? 0),
                'sell_through' => $row->capacity
                    ? round(((int) $row->tickets_sold) / ((int) $row->capacity), 4) : null,
            ])->values()->all();

        $gatewayExpr = "COALESCE(NULLIF(TRIM(payments.gateway), ''), NULLIF(TRIM(orders.payment_gateway), ''), 'unknown')";
        $paymentCurrencyExpr = $this->currencyExpression('COALESCE(payments.currency, orders.currency)');
        $channels = DB::table('payments')
            ->join('orders', 'orders.id', '=', 'payments.order_id')
            ->where('orders.event_id', $eventId)
            ->whereIn('payments.status', ['success', 'refunded', 'partially_refunded', 'charged_back'])
            ->whereRaw('COALESCE(payments.paid_at, payments.created_at) >= ?', [$start])
            ->whereRaw('COALESCE(payments.paid_at, payments.created_at) < ?', [$end])
            ->selectRaw("{$gatewayExpr} as channel")
            ->selectRaw("{$paymentCurrencyExpr} as currency")
            ->selectRaw('COUNT(DISTINCT payments.order_id) as orders_count')
            ->selectRaw('COALESCE(SUM(payments.amount), 0) as gross')
            ->groupByRaw($gatewayExpr)->groupByRaw($paymentCurrencyExpr)
            ->orderBy('channel')->orderBy('currency')->get()
            ->map(fn ($row) => [
                'channel' => $row->channel,
                'currency' => $row->currency,
                'orders' => (int) $row->orders_count,
                'gross' => $this->money($row->gross),
            ])->values()->all();

        return [
            'transactions' => $transactions,
            'transactions_total' => $transactionsTotal,
            'transactions_page' => $transactionsPage,
            'transactions_per_page' => $transactionsPerPage,
            'transactions_last_page' => max(1, (int) ceil($transactionsTotal / $transactionsPerPage)),
            'funnel' => $funnel,
            'cohorts' => $cohorts,
            'pricing' => $pricing,
            'channels' => $channels,
        ];
    }

    // ── Output formatters ────────────────────────────────────────────

    public function totalsFor(array $aggregate, int $eventId): array
    {
        return collect($aggregate['totals'])
            ->where('event_id', $eventId)
            ->sortBy('currency')
            ->map(fn ($row) => $this->formatTotalsRow($row))
            ->values()->all();
    }

    /** Totals summed across events, still separated by currency (admin/dashboard). */
    public function totalsAcrossEvents(array $aggregate): array
    {
        $byCurrency = [];
        foreach ($aggregate['totals'] as $row) {
            $this->addTo($byCurrency, $row['currency'], [
                'currency' => $row['currency'],
                'gross' => $row['gross'] ?? 0, 'refunds' => $row['refunds'] ?? 0,
                'orders' => $row['orders'] ?? 0,
                'tickets_sold' => $row['tickets_sold'] ?? 0,
                'tickets_refunded' => $row['tickets_refunded'] ?? 0,
            ]);
        }

        return collect($byCurrency)->sortBy('currency')
            ->map(fn ($row) => $this->formatTotalsRow($row))->values()->all();
    }

    public function timelineFor(array $aggregate, int $eventId): array
    {
        return collect($aggregate['timeline'])
            ->where('event_id', $eventId)
            ->sortBy([['bucket', 'asc'], ['currency', 'asc']])
            ->map(fn ($row) => [
                'bucket' => $row['bucket'],
                'currency' => $row['currency'],
                'gross' => $this->money($row['gross'] ?? 0),
                'refunds' => $this->money($row['refunds'] ?? 0),
                'net' => $this->money(($row['gross'] ?? 0) - ($row['refunds'] ?? 0)),
                'tickets_sold' => (int) ($row['tickets_sold'] ?? 0),
                'tickets_refunded' => (int) ($row['tickets_refunded'] ?? 0),
                'net_tickets' => (int) (($row['tickets_sold'] ?? 0) - ($row['tickets_refunded'] ?? 0)),
            ])->values()->all();
    }

    public function tiersFor(array $aggregate, int $eventId): array
    {
        return collect($aggregate['tiers'])
            ->where('event_id', $eventId)
            ->sortBy([['name', 'asc'], ['currency', 'asc']])
            ->map(fn ($row) => [
                'tier_id' => $row['tier_id'],
                'name' => $row['name'],
                'currency' => $row['currency'],
                'gross' => $this->money($row['gross'] ?? 0),
                'refunds' => $this->money($row['refunds'] ?? 0),
                'net' => $this->money(($row['gross'] ?? 0) - ($row['refunds'] ?? 0)),
                'tickets_sold' => (int) ($row['tickets_sold'] ?? 0),
                'tickets_refunded' => (int) ($row['tickets_refunded'] ?? 0),
                'net_tickets' => (int) (($row['tickets_sold'] ?? 0) - ($row['tickets_refunded'] ?? 0)),
            ])->values()->all();
    }

    private function formatTotalsRow(array $row): array
    {
        return [
            'currency' => $row['currency'],
            'gross' => $this->money($row['gross'] ?? 0),
            'refunds' => $this->money($row['refunds'] ?? 0),
            'net' => $this->money(($row['gross'] ?? 0) - ($row['refunds'] ?? 0)),
            'orders' => (int) ($row['orders'] ?? 0),
            'tickets_sold' => (int) ($row['tickets_sold'] ?? 0),
            'tickets_refunded' => (int) ($row['tickets_refunded'] ?? 0),
            'net_tickets' => (int) (($row['tickets_sold'] ?? 0) - ($row['tickets_refunded'] ?? 0)),
            // PRD step 143: per-currency average ticket price (gross /
            // tickets sold); null when nothing sold, never fabricated.
            'averageTicketPrice' => ($row['tickets_sold'] ?? 0) > 0
                ? $this->money(($row['gross'] ?? 0) / $row['tickets_sold'])
                : null,
        ];
    }

    // ── Bucketing ────────────────────────────────────────────────────

    /**
     * SQL bucket expression. Postgres buckets in the requested timezone
     * directly; SQLite has no timezone database, so it buckets by UTC
     * hour and normalizeBucket() re-buckets that hour instant in PHP
     * (exact across DST). Stored timestamps are UTC-naive.
     *
     * @return array{0: string, 1: array}
     */
    private function bucketExpression(string $column, string $interval, string $timezone): array
    {
        $driver = DB::connection()->getDriverName();

        if ($driver === 'pgsql') {
            $format = $interval === 'hour' ? 'YYYY-MM-DD HH24:00:00' : 'YYYY-MM-DD';
            // Literals, not bindings: Postgres does not consider
            // date_trunc($1, ...) in SELECT identical to
            // date_trunc($5, ...) in GROUP BY and raises 42803.
            // Interval is whitelisted; timezone is validated against
            // the IANA list in parseRange and re-checked here.
            $unit = in_array($interval, ['hour', 'day', 'week', 'month'], true) ? $interval : 'day';
            $tz = in_array($timezone, \DateTimeZone::listIdentifiers(), true) ? $timezone : 'UTC';

            return ["to_char(date_trunc('{$unit}', ({$column}) AT TIME ZONE 'UTC' AT TIME ZONE '{$tz}'), '{$format}')", []];
        }

        if ($driver === 'sqlite' && $timezone === 'UTC') {
            // Exact in SQL when no timezone conversion is needed; this
            // also keeps all-time admin aggregates to one row per bucket.
            return [match ($interval) {
                'hour' => "strftime('%Y-%m-%d %H:00:00', {$column})",
                'week' => "date({$column}, '-' || ((CAST(strftime('%w', {$column}) AS INTEGER) + 6) % 7) || ' days')",
                'month' => "strftime('%Y-%m-01', {$column})",
                default => "strftime('%Y-%m-%d', {$column})",
            }, []];
        }

        // sqlite / mysql with a timezone: UTC hour bucket, re-bucketed in PHP.
        return $driver === 'mysql'
            ? ["DATE_FORMAT({$column}, '%Y-%m-%d %H:00:00')", []]
            : ["strftime('%Y-%m-%d %H:00:00', {$column})", []];
    }

    private function normalizeBucket(string $rawBucket, string $timezone, string $interval): string
    {
        if (DB::connection()->getDriverName() === 'pgsql'
            || (DB::connection()->getDriverName() === 'sqlite' && $timezone === 'UTC')) {
            return $rawBucket; // already the local bucket start
        }

        return $this->bucketForInstant(Carbon::parse($rawBucket, 'UTC'), $timezone, $interval);
    }

    public function bucketForInstant(Carbon $instantUtc, string $timezone, string $interval): string
    {
        $local = $instantUtc->copy()->setTimezone($timezone);

        return match ($interval) {
            'hour' => $local->format('Y-m-d H:00:00'),
            'week' => $local->startOfWeek(Carbon::MONDAY)->format('Y-m-d'),
            'month' => $local->startOfMonth()->format('Y-m-d'),
            default => $local->format('Y-m-d'),
        };
    }

    // ── Helpers ──────────────────────────────────────────────────────

    private function currencyExpression(string $column): string
    {
        $fallback = strtoupper((string) config('payment.currency', 'NGN'));
        $fallback = preg_match('/^[A-Z]{3}$/', $fallback) ? $fallback : 'NGN';

        return "UPPER(COALESCE(NULLIF(TRIM({$column}), ''), '{$fallback}'))";
    }

    private function dbTime(Carbon $instant): string
    {
        $utc = $instant->copy()->setTimezone('UTC');
        // SQLite compares timestamps lexically and stored values have
        // no fractional part: a bound of '...00:00:00.000000' would
        // sort after a stored '...00:00:00' and break exact-boundary
        // exclusion. Emit fractional digits only when non-zero.
        if ((int) $utc->format('u') === 0) {
            return $utc->format('Y-m-d H:i:s');
        }

        return rtrim($utc->format('Y-m-d H:i:s.u'), '0');
    }

    private function money(float|int|string $value): float
    {
        return round((float) $value, 2);
    }

    private function key(mixed ...$parts): string
    {
        return implode('|', array_map(fn ($p) => (string) $p, $parts));
    }

    private function addTo(array &$bucket, string $key, array $values): void
    {
        if (!isset($bucket[$key])) {
            $bucket[$key] = array_merge([
                'gross' => 0.0, 'refunds' => 0.0, 'orders' => 0,
                'tickets_sold' => 0, 'tickets_refunded' => 0,
            ], $values);

            return;
        }
        foreach ($values as $field => $value) {
            if (in_array($field, ['gross', 'refunds', 'orders', 'tickets_sold', 'tickets_refunded'], true)) {
                $bucket[$key][$field] = ($bucket[$key][$field] ?? 0) + $value;
            } elseif (!isset($bucket[$key][$field])) {
                $bucket[$key][$field] = $value;
            }
        }
    }
}

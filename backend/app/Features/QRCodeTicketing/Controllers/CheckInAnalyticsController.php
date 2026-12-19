<?php

namespace App\Features\QRCodeTicketing\Controllers;

use App\Features\CheckIn\Policies\CheckInPolicy;
use App\Http\Controllers\Controller;
use App\Models\Event;
use Carbon\Carbon;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

/**
 * Check-in aggregates computed in SQL (counts / grouped buckets),
 * never by loading every ticket row into PHP.
 */
class CheckInAnalyticsController extends Controller
{
    public function __construct(private CheckInPolicy $checkInPolicy)
    {
    }

    /**
     * GET /api/venue/events/{event}/check-ins
     * Optional start_date/end_date (YYYY-MM-DD or ISO), timezone (IANA).
     */
    public function index(Request $request, string $eventId)
    {
        $user = $request->user();
        if (!$user) {
            abort(401, 'Unauthenticated');
        }
        if (!$this->checkInPolicy->isVenueStaff($user)) {
            abort(403, 'Only venue staff can view check-in analytics.');
        }

        $event = \App\Support\IdGuard::isBigintId($eventId) ? Event::withTrashed()->find($eventId) : null;
        if (!$event) {
            return response()->json(['success' => false, 'message' => 'Event not found.'], 404);
        }
        if (!$this->checkInPolicy->canAccessEvent($user, $event)) {
            return response()->json(['success' => false, 'message' => 'You are not authorized to access this event.'], 403);
        }

        [$startUtc, $endExclusiveUtc, $timezone] = self::parseRange($request);

        return response()->json([
            'success' => true,
            'data' => self::aggregate($event, $startUtc, $endExclusiveUtc, $timezone),
        ]);
    }

    /**
     * Parse optional start_date/end_date (+ camelCase aliases) and
     * timezone into a half-open UTC range. Date-only end covers the
     * whole local day. Invalid input is a 422, range bounded to 366d.
     *
     * @return array{0: ?Carbon, 1: ?Carbon, 2: string}
     */
    public static function parseRange(Request $request): array
    {
        $timezone = $request->query('timezone', config('app.timezone', 'UTC'));
        if (!is_string($timezone) || !in_array($timezone, \DateTimeZone::listIdentifiers(), true)) {
            throw ValidationException::withMessages(['timezone' => 'The timezone must be a valid IANA timezone.']);
        }

        $parse = function (mixed $raw, string $field) use ($timezone): ?array {
            if ($raw === null || $raw === '') {
                return null;
            }
            if (!is_string($raw)) {
                throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
            }
            $value = trim($raw);
            if (preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $value, $m)) {
                if (!checkdate((int) $m[2], (int) $m[3], (int) $m[1])) {
                    throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
                }

                return ['instant' => Carbon::parse($value, $timezone)->setTimezone('UTC'), 'date_only' => true, 'local_date' => $value];
            }
            if (!preg_match('/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:?\d{2})?$/', $value)) {
                throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
            }
            try {
                $instant = Carbon::parse($value, $timezone)->setTimezone('UTC');
            } catch (\Throwable) {
                throw ValidationException::withMessages([$field => "The {$field} must be a valid date."]);
            }

            return ['instant' => $instant, 'date_only' => false, 'local_date' => null];
        };

        $start = $parse($request->query('start_date', $request->query('startDate')), 'start_date');
        $end = $parse($request->query('end_date', $request->query('endDate')), 'end_date');

        $startUtc = $start['instant'] ?? null;
        $endExclusiveUtc = null;
        if ($end !== null) {
            $endExclusiveUtc = $end['date_only']
                ? Carbon::parse($end['local_date'], $timezone)->addDay()->setTimezone('UTC')
                : $end['instant']->copy()->addMicrosecond();
        }

        if ($startUtc !== null && $endExclusiveUtc !== null) {
            if ($startUtc->gte($endExclusiveUtc)) {
                throw ValidationException::withMessages(['end_date' => 'The end_date must be on or after start_date.']);
            }
            if ($endExclusiveUtc->getTimestamp() - $startUtc->getTimestamp() > 366 * 86400) {
                throw ValidationException::withMessages(['end_date' => 'The date range must not exceed 366 days.']);
            }
        }

        return [$startUtc, $endExclusiveUtc, $timezone];
    }

    public static function aggregate(Event $event, ?Carbon $startUtc, ?Carbon $endExclusiveUtc, string $timezone = 'UTC'): array
    {
        $eventId = $event->id;

        $totalTickets = DB::table('tickets')
            ->where('event_id', $eventId)
            ->where(function ($q) {
                $q->whereNull('status')->orWhereNotIn('status', ['void', 'purged', 'refunded']);
            })
            ->count();

        // Fractional digits only when non-zero: SQLite compares
        // timestamps lexically against stored 'Y-m-d H:i:s' values.
        $dbTime = function (Carbon $instant): string {
            return (int) $instant->format('u') === 0
                ? $instant->format('Y-m-d H:i:s')
                : rtrim($instant->format('Y-m-d H:i:s.u'), '0');
        };
        $checkedIn = fn () => DB::table('tickets')
            ->where('event_id', $eventId)
            ->where('status', 'checked_in')
            ->when($startUtc, fn ($q) => $q->where('checked_in_at', '>=', $dbTime($startUtc)))
            ->when($endExclusiveUtc, fn ($q) => $q->where('checked_in_at', '<', $dbTime($endExclusiveUtc)));

        $totalCheckedIn = $checkedIn()->count();
        $checkInRate = $totalTickets > 0 ? round(($totalCheckedIn / $totalTickets) * 100, 1) : 0;

        // Group by UTC hour in SQL, re-bucket to the local hour in PHP
        // (SQLite has no timezone database; exact across DST).
        $driver = DB::connection()->getDriverName();
        $hourExpr = $driver === 'pgsql'
            ? "to_char(date_trunc('hour', checked_in_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD HH24:00:00')"
            : ($driver === 'mysql'
                ? "DATE_FORMAT(checked_in_at, '%Y-%m-%d %H:00:00')"
                : "strftime('%Y-%m-%d %H:00:00', checked_in_at)");

        $byHourCounts = [];
        $hourRows = $checkedIn()
            ->whereNotNull('checked_in_at')
            ->selectRaw("{$hourExpr} as hour_bucket")
            ->selectRaw('COUNT(*) as aggregate_count')
            ->groupBy('hour_bucket')
            ->get();
        foreach ($hourRows as $row) {
            $hour = Carbon::parse($row->hour_bucket, 'UTC')->setTimezone($timezone)->format('H');
            $byHourCounts[$hour] = ($byHourCounts[$hour] ?? 0) + (int) $row->aggregate_count;
        }
        ksort($byHourCounts);

        $peakCheckInHour = 0;
        $peakCount = 0;
        foreach ($byHourCounts as $hour => $count) {
            if ($count > $peakCount) {
                $peakCount = $count;
                $peakCheckInHour = (int) $hour;
            }
        }

        $byTier = [];
        $tierRows = $checkedIn()
            ->selectRaw("COALESCE(tier, '') as tier_name")
            ->selectRaw('COUNT(*) as aggregate_count')
            ->groupBy('tier_name')
            ->get();
        foreach ($tierRows as $row) {
            $count = (int) $row->aggregate_count;
            $byTier[(string) $row->tier_name] = [
                'count' => $count,
                'percentage' => $totalCheckedIn > 0 ? round(($count / $totalCheckedIn) * 100, 1) : 0,
            ];
        }

        $averageCheckInTime = 0;
        if ($totalCheckedIn > 0 && $event->start_datetime) {
            $eventStart = Carbon::parse($event->start_datetime)->setTimezone('UTC')->format('Y-m-d H:i:s');
            $avgExpr = $driver === 'pgsql'
                ? 'AVG(EXTRACT(EPOCH FROM (checked_in_at - ?::timestamp)) / 60)'
                : ($driver === 'mysql'
                    ? 'AVG(TIMESTAMPDIFF(SECOND, ?, checked_in_at) / 60)'
                    : 'AVG((julianday(checked_in_at) - julianday(?)) * 1440)');
            $avg = $checkedIn()
                ->whereNotNull('checked_in_at')
                ->selectRaw("{$avgExpr} as avg_minutes", [$eventStart])
                ->value('avg_minutes');
            $averageCheckInTime = $avg !== null ? round((float) $avg, 1) : 0;
        }

        return [
            'event_id' => $eventId,
            'event_title' => $event->title,
            'total_checked_in' => $totalCheckedIn,
            'total_tickets' => $totalTickets,
            'check_in_rate' => $checkInRate,
            'peak_check_in_hour' => $peakCheckInHour,
            'average_check_in_time_minutes' => $averageCheckInTime,
            'check_ins_by_hour' => $byHourCounts,
            'check_ins_by_tier' => $byTier,
            'generated_at' => now()->toDateTimeString(),
        ];
    }
}

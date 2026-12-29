<?php

namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Log;

/**
 * CSP violation reports. POST /api/csp-report is public (browsers
 * send it unauthenticated) and throttled at the route; it stores
 * nothing raw — only a bounded aggregate (directive + blocked
 * origin, capped entries) in cache plus a truncated log line.
 * GET /api/admin/csp-reports is admin-gated at the route and here.
 */
class CspReportController extends Controller
{
    private const CACHE_KEY = 'csp:report-summary';

    private const MAX_ENTRIES = 100;

    public function store(Request $request): Response
    {
        // Bounded intake: reports are small; anything huge is noise.
        if (strlen((string) $request->getContent()) > 16384) {
            return response()->noContent(413);
        }

        $report = $request->input('csp-report');
        if (! is_array($report)) {
            // Reporting API (report-to) sends a list of envelopes.
            $first = $request->input('0.body') ?? $request->input('body');
            $report = is_array($first) ? $first : [];
        }

        $directive = self::clean($report['effective-directive']
            ?? $report['effectiveDirective']
            ?? $report['violated-directive']
            ?? $report['violatedDirective'] ?? 'unknown', 64);
        $blocked = self::originOf((string) ($report['blocked-uri']
            ?? $report['blockedURL'] ?? $report['blocked_uri'] ?? ''));
        $document = self::originOf((string) ($report['document-uri']
            ?? $report['documentURL'] ?? $report['document_uri'] ?? ''));

        Log::warning('csp violation report', [
            'directive' => $directive,
            'blocked' => $blocked,
            'document' => $document,
        ]);

        try {
            $summary = Cache::get(self::CACHE_KEY, []);
            if (! is_array($summary)) {
                $summary = [];
            }
            $key = $directive.'|'.$blocked;
            if (! isset($summary[$key]) && count($summary) >= self::MAX_ENTRIES) {
                // Cap reached: count overflow under one bucket.
                $key = 'overflow|';
            }
            $summary[$key] ??= [
                'directive' => $directive,
                'blocked' => $blocked,
                'count' => 0,
                'last_seen_at' => null,
            ];
            $summary[$key]['count']++;
            $summary[$key]['last_seen_at'] = now()->toIso8601String();
            Cache::put(self::CACHE_KEY, $summary, now()->addDays(7));
        } catch (\Throwable) {
            // Aggregation must never break report intake.
        }

        return response()->noContent();
    }

    public function summary(Request $request): JsonResponse
    {
        $user = $request->user();
        if (! $user || ! $user->isAdmin()) {
            return response()->json(['message' => 'Forbidden'], 403);
        }

        $summary = Cache::get(self::CACHE_KEY, []);
        $rows = is_array($summary) ? array_values($summary) : [];
        usort($rows, fn ($a, $b) => ($b['count'] ?? 0) <=> ($a['count'] ?? 0));

        return response()->json([
            'data' => $rows,
            'total' => array_sum(array_column($rows, 'count')),
        ]);
    }

    private static function clean(string $value, int $max): string
    {
        return substr(preg_replace('/[^\w.\- ]+/', '', trim($value)) ?: 'unknown', 0, $max);
    }

    /** Origin (scheme://host[:port]) only — never paths/queries. */
    private static function originOf(string $uri): string
    {
        $uri = trim($uri);
        if ($uri === '' || in_array($uri, ['inline', 'eval', 'data', 'blob'], true)) {
            return substr($uri, 0, 64);
        }
        $parts = parse_url($uri);
        if (! is_array($parts) || empty($parts['host'])) {
            return 'unknown';
        }
        $origin = ($parts['scheme'] ?? 'https').'://'.$parts['host'];
        if (! empty($parts['port'])) {
            $origin .= ':'.$parts['port'];
        }

        return substr($origin, 0, 255);
    }
}

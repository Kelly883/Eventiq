<?php
namespace App\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * CSP violation report sink (report-uri). Aggregates sanitized
 * directive/blocked-uri fingerprints so Report-Only can be checked
 * before enforcing. Never stores query strings or full URLs.
 */
class CspReportController extends Controller
{
    public function store(Request $request): JsonResponse
    {
        $report = $request->input('csp-report') ?? $request->all();
        if (is_array($report) && isset($report[0]['body'])) $report = $report[0]['body']; // Reporting API v1
        $directive = substr((string) ($report['violated-directive'] ?? $report['effectiveDirective'] ?? ''), 0, 100);
        $blocked = self::sanitizeUri((string) ($report['blocked-uri'] ?? $report['blockedURL'] ?? ''));
        $document = self::sanitizeUri((string) ($report['document-uri'] ?? $report['documentURL'] ?? ''));
        if ($directive === '' && $blocked === '') return response()->json(['ok' => true], 202);
        $fingerprint = hash('sha256', $directive . '|' . $blocked);
        try {
            if (Schema::hasTable('csp_violation_reports')) {
                $existing = DB::table('csp_violation_reports')->where('fingerprint', $fingerprint)->first();
                if ($existing) {
                    DB::table('csp_violation_reports')->where('id', $existing->id)
                        ->update(['hits' => $existing->hits + 1, 'last_seen_at' => now(), 'updated_at' => now()]);
                } else {
                    DB::table('csp_violation_reports')->insert([
                        'fingerprint' => $fingerprint, 'directive' => $directive,
                        'blocked_uri' => $blocked, 'document_uri' => $document,
                        'hits' => 1, 'last_seen_at' => now(), 'created_at' => now(), 'updated_at' => now(),
                    ]);
                }
            }
        } catch (\Throwable $e) {
            Log::warning('csp_report.store_failed', ['error' => $e->getMessage()]);
        }
        return response()->json(['ok' => true], 202);
    }

    /** Admin readiness summary: distinct violations + hits, newest first. */
    public function summary(Request $request): JsonResponse
    {
        if (!$request->user()?->isAdmin()) return response()->json(['message' => 'Admins only.'], 403);
        if (!Schema::hasTable('csp_violation_reports')) return response()->json(['data' => [], 'enforce_ready' => false]);
        $rows = DB::table('csp_violation_reports')->orderByDesc('last_seen_at')->limit(100)->get();
        return response()->json(['data' => $rows, 'enforce_ready' => $rows->isEmpty()]);
    }

    private static function sanitizeUri(string $uri): string
    {
        $uri = trim($uri);
        if ($uri === '' || in_array($uri, ['inline', 'eval', 'data', 'blob'], true)) return substr($uri, 0, 50);
        $parts = parse_url($uri);
        if (!$parts || empty($parts['host'])) return substr(preg_replace('/[?#].*/', '', $uri), 0, 255);
        return substr(($parts['scheme'] ?? 'https') . '://' . $parts['host'] . ($parts['path'] ?? ''), 0, 255);
    }
}

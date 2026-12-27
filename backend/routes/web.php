<?php

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Route;

// Placeholder web routes file (needed by Laravel's default bootstrap).
// This project primarily exposes API routes.

// Liveness/readiness probe (Render healthCheckPath). Fast DB check:
// a single `select 1`; 503 when the database is unreachable so traffic
// is not routed to an instance that cannot serve. No other dependency
// (Redis/mail) is probed here — those failures should not pull the
// whole API out of rotation.
Route::get('/health', function () {
    try {
        DB::select('select 1');
    } catch (\Throwable) {
        return response()->json(['status' => 'error', 'database' => 'unavailable'], 503);
    }

    return response()->json(['status' => 'ok', 'database' => 'ok']);
});

// Public-safe build stamp: deployed commit + build time only, so what
// is live can be read directly instead of inferred from health probes.
// Missing/malformed build details report "unknown" — never guessed.
Route::get('/version', function () {
    $commit = config('build.commit');
    $commit = is_string($commit) && preg_match('/^[0-9a-f]{7,40}$/i', trim($commit))
        ? strtolower(trim($commit))
        : 'unknown';

    $time = config('build.time');
    if (! $time && is_file(config('build.time_file'))) {
        $time = trim((string) file_get_contents(config('build.time_file')));
    }
    $parsed = $time ? strtotime((string) $time) : false;
    $buildTime = $parsed !== false ? gmdate('Y-m-d\TH:i:s\Z', $parsed) : 'unknown';

    return response()
        ->json(['commit' => $commit, 'build_time' => $buildTime])
        ->header('Cache-Control', 'no-store');
});

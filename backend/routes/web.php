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

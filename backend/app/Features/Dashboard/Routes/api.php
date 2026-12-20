<?php

use Illuminate\Support\Facades\Route;
use App\Features\Dashboard\Controllers\DashboardController;

Route::middleware('bearer')->prefix('organizer')->group(function () {
    // PRD step 144: 20/min per user on each GET endpoint (separate
    // buckets, so polling one cannot starve another), 10/min PATCH.
    Route::get('/dashboard/overview', [DashboardController::class, 'overview'])
        ->middleware('throttle:dashboard-organizer-overview');

    // Legacy alias for backward compatibility (shares overview bucket)
    Route::get('/dashboard/metrics', [DashboardController::class, 'getMetrics'])
        ->middleware('throttle:dashboard-organizer-overview');

    Route::get('/dashboard/events', [DashboardController::class, 'events'])
        ->middleware('throttle:dashboard-events');

    Route::get('/dashboard/events/{eventId}', [DashboardController::class, 'eventDetail'])
        ->middleware('throttle:dashboard-event-detail');

    Route::get('/dashboard/preferences', [DashboardController::class, 'getPreferences'])
        ->middleware('throttle:dashboard-preferences');
    Route::match(['put', 'patch'], '/dashboard/preferences', [DashboardController::class, 'updatePreferences'])
        ->middleware('throttle:dashboard-preferences-update');

    Route::get('/dashboard/activity-feed', [DashboardController::class, 'getActivityFeed'])
        ->middleware('throttle:dashboard-activity');
});

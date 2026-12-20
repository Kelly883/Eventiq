<?php

use Illuminate\Support\Facades\Route;
use App\Features\Analytics\Controllers\AnalyticsController;

// Organizer routes for analytics
Route::middleware('bearer')->prefix('organizer')->group(function () {
    Route::get('/events/{event}/analytics/summary', [AnalyticsController::class, 'getSummary'])
        ->middleware('throttle:analytics-summary');
    Route::get('/events/{event}/analytics/sales-velocity', [AnalyticsController::class, 'getSalesVelocity'])
        ->middleware('throttle:analytics-sales-velocity');
    Route::get('/events/{event}/analytics/detailed', [AnalyticsController::class, 'getDetailed'])
        ->middleware('throttle:analytics-detailed');
    Route::get('/events/{event}/analytics/export', [AnalyticsController::class, 'export'])
        ->middleware('throttle:analytics-export');
    Route::get('/analytics/comparison', [AnalyticsController::class, 'getComparison'])
        ->middleware('throttle:analytics-comparison');
    // PRD 282 endpoint names (aliases of the frontend contract above).
    Route::get('/analytics/compare-events', [AnalyticsController::class, 'getComparison'])
        ->middleware('throttle:analytics-comparison');
    Route::get('/analytics/events-list', [AnalyticsController::class, 'getEventsList'])
        ->middleware('throttle:analytics-summary');
});

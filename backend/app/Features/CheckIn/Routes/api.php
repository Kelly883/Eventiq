<?php

use Illuminate\Support\Facades\Route;
use App\Features\CheckIn\Controllers\CheckInController;
use App\Http\Controllers\Venue\CheckInController as VenueCheckInController;

// Check-in routes (venue staff)
Route::middleware('bearer')->prefix('venue')->group(function () {
    Route::post('/check-in', [VenueCheckInController::class, 'store'])->middleware('throttle:venue-manual-check-in');
    Route::get('/check-ins', [CheckInController::class, 'index'])->middleware('throttle:venue-check-in-search');
    Route::get('/check-ins/search', [CheckInController::class, 'search'])->middleware('throttle:venue-check-in-search');
    Route::get('/check-ins/stats', [CheckInController::class, 'stats'])->middleware('throttle:venue-check-in-stats');
    Route::get('/check-ins/export', [CheckInController::class, 'export'])->middleware('throttle:venue-check-in-export');
    Route::get('/check-ins/history', [CheckInController::class, 'history'])->middleware('throttle:venue-check-in-search');
    Route::get('/check-ins/{ticket}', [CheckInController::class, 'show'])->middleware('throttle:venue-check-in-search');
});

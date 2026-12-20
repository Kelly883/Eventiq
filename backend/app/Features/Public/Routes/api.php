<?php

use Illuminate\Support\Facades\Route;
use App\Features\Public\Controllers\EventController;

// Public event discovery endpoints — no auth required, rate-limited
// to 30/min per IP via the 'discovery' limiter (AppServiceProvider).
// Canonical browse/detail/related live at /api/events*; these remain
// supported aliases with the same published/public/upcoming rules.
// whereNumber('event'): non-numeric ids are routing 404s, never 500s.
Route::middleware('throttle:discovery')->prefix('public')->group(function () {
    // Primary endpoints
    Route::get('/events', [EventController::class, 'index']);
    Route::get('/events/search', [EventController::class, 'search']);
    Route::get('/events/filters', [EventController::class, 'filters']);
    Route::get('/events/category/{category}', [EventController::class, 'byCategory']);
    Route::get('/events/{event}', [EventController::class, 'show'])->whereNumber('event');
    Route::get('/events/{event}/pricing', [EventController::class, 'pricing'])->whereNumber('event');
    Route::get('/events/{event}/related', [EventController::class, 'related'])->whereNumber('event');

    // Legacy endpoints (kept for backward compatibility)
    Route::get('/categories', [EventController::class, 'categories']);
    Route::get('/events/{event}/ticket-tiers', [EventController::class, 'ticketTiers'])->whereNumber('event');
    Route::get('/events/{event}/pricing-windows', [EventController::class, 'pricingWindows'])->whereNumber('event');
    Route::get('/events/{event}/analytics', [EventController::class, 'analytics'])->whereNumber('event');
    Route::get('/events/{event}/availability', [EventController::class, 'availability'])->whereNumber('event');
});

// PRD step 145 literal paths, aliasing the same controller/actions as
// /api/public/events* above (identical visibility, validation and
// 30/min-per-IP discovery throttle). Literal segments are registered
// before {event}; whereNumber keeps /events/public/calendar* (step
// 146, registered later) reachable.
Route::middleware('throttle:discovery')->prefix('events/public')->group(function () {
    Route::get('/list', [EventController::class, 'index']);
    Route::get('/search', [EventController::class, 'search']);
    Route::get('/filters', [EventController::class, 'filters']);
    Route::get('/category/{category}', [EventController::class, 'byCategory']);
    Route::get('/{event}', [EventController::class, 'show'])->whereNumber('event');
    Route::get('/{event}/pricing', [EventController::class, 'pricing'])->whereNumber('event');
    Route::get('/{event}/related', [EventController::class, 'related'])->whereNumber('event');
});

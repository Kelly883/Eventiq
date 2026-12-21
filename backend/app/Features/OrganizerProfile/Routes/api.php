<?php

use App\Features\OrganizerProfile\Controllers\OrganizerProfileController;
use Illuminate\Support\Facades\Route;

// Protected organizer profile routes — spec URLs (bearer handles Sanctum + Bearer token)
// Must be BEFORE the {id} wildcard so /me is not captured as {id}=me
Route::middleware('bearer')->group(function () {
    Route::get('/organizers/me', [OrganizerProfileController::class, 'me']);
    Route::patch('/organizers/me/update', [OrganizerProfileController::class, 'update'])->middleware('throttle:organizer-update');
    Route::get('/organizers/me/profile-settings', [OrganizerProfileController::class, 'profileSettings']);
    Route::put('/organizers/me/profile-settings', [OrganizerProfileController::class, 'updateProfileSettings'])->middleware('throttle:organizer-update');
    Route::post('/organizers/me/upload-avatar', [OrganizerProfileController::class, 'uploadAvatar'])->middleware('throttle:organizer-avatar');
    // PRD 306: organizer profile deletion (owner-only, 409 on blockers).
    Route::delete('/organizers/me/profile', [OrganizerProfileController::class, 'destroyProfile'])->middleware('throttle:organizer-update');
});

// Public organizer profile — 20/min per IP, supports optional auth for private owner view
// Explicitly exclude "me" so /organizers/me is not captured as {id}=me (defense in depth, order already fixes)
Route::middleware(['bearer.optional', 'throttle:organizer-public'])->group(function () {
    Route::get('/organizers/{id}', [OrganizerProfileController::class, 'show'])->where('id', '[0-9]{1,18}');
});

// Step 192: follow/unfollow + contact form (authenticated only).
Route::middleware('bearer')->group(function () {
    Route::post('/organizers/{id}/follow', [OrganizerProfileController::class, 'follow'])
        ->where('id', '[0-9]{1,18}')->middleware('throttle:organizer-follow');
    Route::delete('/organizers/{id}/follow', [OrganizerProfileController::class, 'unfollow'])
        ->where('id', '[0-9]{1,18}')->middleware('throttle:organizer-follow');
    Route::post('/organizers/{id}/contact', [OrganizerProfileController::class, 'contact'])
        ->where('id', '[0-9]{1,18}')->middleware('throttle:organizer-contact');
});

Route::middleware(['bearer.optional', 'throttle:organizer-public-events'])->group(function () {
    Route::get('/organizers/{id}/events', [OrganizerProfileController::class, 'events'])->where('id', '[0-9]{1,18}');
});

// Legacy singular routes for backward compat (frontend still uses /organizer/profile)
// Support both bearer (custom token) and sanctum for audit-log
Route::middleware('bearer')->group(function () {
    Route::get('/organizer/profile/audit-log', [OrganizerProfileController::class, 'auditLog']);
});
// 'bearer' accepts both the custom login token and a Sanctum
// session, so legacy /organizer/profile reaches the real controller
// for the same clients as /organizers/me.
Route::middleware('bearer')->group(function () {
    Route::prefix('organizer')->group(function () {
        Route::get('/profile', [OrganizerProfileController::class, 'edit']);
        // PRD 279: legacy alias shares the canonical 5/min update limit.
        Route::put('/profile', [OrganizerProfileController::class, 'update'])->middleware('throttle:organizer-update');
        Route::patch('/profile', [OrganizerProfileController::class, 'update'])->middleware('throttle:organizer-update');
    });
});

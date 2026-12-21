<?php

use App\Features\ApiKeys\Controllers\ApiKeyController;
use Illuminate\Support\Facades\Route;

// PRD 277: legacy alias carries the same role + throttle as
// /developer/api-keys — an attendee with an organizer profile row
// must not mint keys through the back door.
Route::middleware(['bearer', 'role:organizer', 'throttle:developer-portal'])->prefix('organizer/api-keys')->group(function () {
    Route::get('/', [ApiKeyController::class, 'index']);
    Route::post('/', [ApiKeyController::class, 'store'])->middleware('throttle:developer-portal-create');
    Route::delete('/{id}', [ApiKeyController::class, 'destroy'])->where('id', '[0-9]{1,18}')->middleware('throttle:developer-portal-delete');
});

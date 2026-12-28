<?php

use App\Features\Notifications\Controllers\NotificationsController;
use Illuminate\Support\Facades\Route;

// Notifications inbox (bearer-authenticated, own rows only).
// NOTE: /notifications/device-tokens* routes live in routes/api.php;
// the {id} segment here is constrained to a UUID-shaped value by the
// controller (404 otherwise) and registered after those literals in
// load order is not required since methods/paths differ.
Route::middleware(['bearer', 'throttle:60,1'])->prefix('notifications')->group(function () {
    Route::get('/', [NotificationsController::class, 'index']);
    Route::get('/unread-count', [NotificationsController::class, 'unreadCountEndpoint']);
    Route::post('/read-all', [NotificationsController::class, 'readAll']);
    Route::patch('/{id}/read', [NotificationsController::class, 'markRead']);
});

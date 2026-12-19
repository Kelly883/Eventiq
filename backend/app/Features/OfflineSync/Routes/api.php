<?php

use Illuminate\Support\Facades\Route;
use App\Features\OfflineSync\Controllers\OfflineSyncController;

Route::prefix('offline-sync')->middleware('bearer')->group(function () {
    Route::post('/enqueue', [OfflineSyncController::class, 'enqueue'])->middleware('throttle:api');
    Route::post('/apply-due', [OfflineSyncController::class, 'applyDue'])->middleware('throttle:api');
    Route::get('/tickets', [OfflineSyncController::class, 'sync'])->middleware('throttle:offline-sync');
});


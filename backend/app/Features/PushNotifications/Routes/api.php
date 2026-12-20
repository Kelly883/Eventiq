<?php

use Illuminate\Support\Facades\Route;
use App\Features\PushNotifications\Controllers\DeviceTokenController;
use App\Features\PushNotifications\Controllers\PushTemplateManagementController;
use App\Features\PushNotifications\Controllers\PushNotificationController;

// Device token routes
Route::middleware('bearer')->group(function () {
    // Alias device-token routes carry the same throttle as the
    // canonical /notifications/device-tokens routes.
    Route::middleware('throttle:push-device-token')->group(function () {
        Route::post('/device-tokens', [DeviceTokenController::class, 'store']);
        Route::delete('/device-tokens/{token}', [DeviceTokenController::class, 'destroy']);
    });
    Route::get('/push-notifications/preferences', [PushNotificationController::class, 'preferences'])->middleware('throttle:push-preferences');
    Route::put('/push-notifications/preferences', [PushNotificationController::class, 'updatePreferences'])->middleware('throttle:push-preferences-write');
    Route::get('/push-notifications/templates', [PushNotificationController::class, 'templates'])->middleware('throttle:push-preferences');
    Route::post('/push-notifications/test', [PushNotificationController::class, 'test'])->middleware('throttle:push-templates-send-test');
});

// Admin push templates. Canonical PATCH; PUT accepted as alias.
Route::middleware(['bearer', 'role:admin', 'throttle:push-templates-send-test'])
    ->prefix('admin/push-templates')->group(function () {
        Route::post('/send-test', [PushTemplateManagementController::class, 'sendTest']);
        Route::post('/{template}/send-test', [PushTemplateManagementController::class, 'sendTest']);
    });

Route::middleware(['bearer', 'role:admin', 'throttle:push-templates'])
    ->prefix('admin/push-templates')->group(function () {
        Route::get('/', [PushTemplateManagementController::class, 'index']);
        Route::get('/{template}', [PushTemplateManagementController::class, 'show']);
        Route::post('/', [PushTemplateManagementController::class, 'store']);
        Route::patch('/{template}', [PushTemplateManagementController::class, 'update']);
        Route::put('/{template}', [PushTemplateManagementController::class, 'update']);
        Route::patch('/{template}/toggle-active', [PushTemplateManagementController::class, 'toggleActive']);
        Route::delete('/{template}', [PushTemplateManagementController::class, 'destroy']);
    });

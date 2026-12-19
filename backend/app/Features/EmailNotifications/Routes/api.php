<?php

use App\Features\EmailNotifications\Controllers\EmailTemplateController;
use Illuminate\Support\Facades\Route;

// Canonical: /admin/email-templates. PUT and /{id}/send-test are
// accepted aliases for older frontend payloads.
Route::middleware(['bearer', 'role:admin', 'throttle:email-templates-send-test'])
    ->prefix('admin/email-templates')->group(function () {
        Route::post('/send-test', [EmailTemplateController::class, 'sendTest']);
        Route::post('/{template}/send-test', [EmailTemplateController::class, 'sendTest']);
    });

Route::middleware(['bearer', 'role:admin', 'throttle:email-templates-list'])
    ->prefix('admin/email-templates')->group(function () {
        Route::get('/', [EmailTemplateController::class, 'index']);
        Route::get('/{template}', [EmailTemplateController::class, 'show']);
        Route::get('/{template}/preview', [EmailTemplateController::class, 'preview']);
        Route::post('/', [EmailTemplateController::class, 'store']);
        Route::patch('/{template}', [EmailTemplateController::class, 'update']);
        Route::put('/{template}', [EmailTemplateController::class, 'update']);
        Route::patch('/{template}/toggle-active', [EmailTemplateController::class, 'toggleActive']);
        Route::delete('/{template}', [EmailTemplateController::class, 'destroy']);
    });

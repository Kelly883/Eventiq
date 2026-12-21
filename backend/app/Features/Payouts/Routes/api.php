<?php

use Illuminate\Support\Facades\Route;
use App\Features\Payouts\Controllers\OrganizerPayoutController;
use App\Features\Payouts\Controllers\AdminSettlementController;

// Organizer routes
Route::middleware('bearer')->prefix('organizer')->group(function () {
    Route::get('/payouts', [OrganizerPayoutController::class, 'list'])->middleware('throttle:payouts-list');
    Route::get('/payouts/list', [OrganizerPayoutController::class, 'list'])->middleware('throttle:payouts-list');
    Route::get('/payouts/summary', [OrganizerPayoutController::class, 'summary'])->middleware('throttle:payouts-list');
    Route::get('/payouts/{payout}', [OrganizerPayoutController::class, 'show'])->whereUuid('payout')->middleware('throttle:payouts-list');
    Route::get('/payouts/{payout}/calculation', [OrganizerPayoutController::class, 'calculation'])->whereUuid('payout')->middleware('throttle:payouts-list');
    Route::post('/payouts/{payout}/retry', [OrganizerPayoutController::class, 'retry'])->whereUuid('payout')->middleware('throttle:admin-settlements-write');
});

// Admin routes
Route::middleware(['bearer', 'role:admin'])->prefix('admin')->group(function () {
    Route::get('/settlements', [AdminSettlementController::class, 'index'])->middleware('throttle:admin-settlements-read');
    Route::get('/settlements/summary', [AdminSettlementController::class, 'summary'])->middleware('throttle:admin-settlements-read');
    Route::get('/settlements/export', [AdminSettlementController::class, 'export'])->middleware('throttle:admin-settlements-export');
    Route::post('/settlements/generate', [AdminSettlementController::class, 'generate'])->middleware('throttle:admin-settlements-write');
    Route::post('/settlements/baseline', [AdminSettlementController::class, 'setBaseline'])->middleware('throttle:admin-settlements-write');
    Route::post('/settlements', [AdminSettlementController::class, 'store'])->middleware('throttle:admin-settlements-write');
    Route::get('/settlements/{payout}', [AdminSettlementController::class, 'show'])->whereUuid('payout')->middleware('throttle:admin-settlements-read');
    Route::post('/settlements/{payout}/approve', [AdminSettlementController::class, 'approve'])->whereUuid('payout')->middleware('throttle:admin-settlements-write');
    Route::post('/settlements/{payout}/reject', [AdminSettlementController::class, 'reject'])->whereUuid('payout')->middleware('throttle:admin-settlements-write');
    Route::post('/settlements/{payout}/cancel', [AdminSettlementController::class, 'cancel'])->whereUuid('payout')->middleware('throttle:admin-settlements-write');
    Route::post('/settlements/{payout}/process', [AdminSettlementController::class, 'processPayout'])->whereUuid('payout')->middleware('throttle:admin-settlements-write');
    Route::post('/settlements/{payout}/retry', [AdminSettlementController::class, 'retry'])->whereUuid('payout')->middleware('throttle:admin-settlements-write');
    Route::post('/settlements/{payout}/fail', [AdminSettlementController::class, 'failPayout'])->whereUuid('payout')->middleware('throttle:admin-settlements-write');

    Route::get('/settlement-policies', [AdminSettlementController::class, 'settlementPolicies'])->middleware('throttle:admin-settlements-read');
    Route::post('/settlement-policies', [AdminSettlementController::class, 'storeSettlementPolicy'])->middleware('throttle:admin-settlements-write');
    Route::put('/settlement-policies/{policy}', [AdminSettlementController::class, 'updateSettlementPolicy'])->whereUuid('policy')->middleware('throttle:admin-settlements-write');
});

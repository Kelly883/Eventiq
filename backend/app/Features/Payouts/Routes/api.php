<?php

use Illuminate\Support\Facades\Route;
use App\Features\Payouts\Controllers\OrganizerPayoutController;
use App\Features\Payouts\Controllers\AdminSettlementController;

// Organizer routes
Route::middleware('bearer')->prefix('organizer')->group(function () {
    Route::get('/payouts', [OrganizerPayoutController::class, 'list'])->middleware('throttle:payouts-list');
    Route::get('/payouts/list', [OrganizerPayoutController::class, 'list'])->middleware('throttle:payouts-list');
    Route::get('/payouts/summary', [OrganizerPayoutController::class, 'summary']);
    Route::get('/payouts/{payout}', [OrganizerPayoutController::class, 'show'])->whereUuid('payout');
    Route::get('/payouts/{payout}/calculation', [OrganizerPayoutController::class, 'calculation'])->whereUuid('payout');
});

// Admin routes
Route::middleware(['bearer', 'role:admin'])->prefix('admin')->group(function () {
    Route::get('/settlements', [AdminSettlementController::class, 'index']);
    Route::get('/settlements/summary', [AdminSettlementController::class, 'summary']);
    Route::get('/settlements/export', [AdminSettlementController::class, 'export']);
    Route::post('/settlements/generate', [AdminSettlementController::class, 'generate']);
    Route::post('/settlements/baseline', [AdminSettlementController::class, 'setBaseline']);
    Route::post('/settlements', [AdminSettlementController::class, 'store']);
    Route::get('/settlements/{payout}', [AdminSettlementController::class, 'show'])->whereUuid('payout');
    Route::post('/settlements/{payout}/approve', [AdminSettlementController::class, 'approve'])->whereUuid('payout');
    Route::post('/settlements/{payout}/reject', [AdminSettlementController::class, 'reject'])->whereUuid('payout');
    Route::post('/settlements/{payout}/cancel', [AdminSettlementController::class, 'cancel'])->whereUuid('payout');
    Route::post('/settlements/{payout}/process', [AdminSettlementController::class, 'processPayout'])->whereUuid('payout');
    Route::post('/settlements/{payout}/retry', [AdminSettlementController::class, 'retry'])->whereUuid('payout');
    Route::post('/settlements/{payout}/fail', [AdminSettlementController::class, 'failPayout'])->whereUuid('payout');

    Route::get('/settlement-policies', [AdminSettlementController::class, 'settlementPolicies']);
    Route::post('/settlement-policies', [AdminSettlementController::class, 'storeSettlementPolicy']);
    Route::put('/settlement-policies/{policy}', [AdminSettlementController::class, 'updateSettlementPolicy'])->whereUuid('policy');
});

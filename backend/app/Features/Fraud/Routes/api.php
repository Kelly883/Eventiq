<?php

use App\Features\Fraud\Http\Controllers\AdminFraudController;
use App\Features\Fraud\Http\Controllers\FraudController;
use Illuminate\Support\Facades\Route;

// Fraud tooling exposes payment-gateway transaction lookups and cross-user
// velocity data — restricted to admins (PRD step 148 paths included;
// they are never attendee-callable). 20/min per user (fraud-check).
Route::middleware(['bearer', 'role:admin', 'throttle:fraud-check'])->prefix('fraud')->group(function () {
    Route::post('/detect', [FraudController::class, 'detect']);
    Route::get('/transactions/paystack/{reference}', [FraudController::class, 'verifyPaystack']);
    Route::get('/transactions/flutterwave/{transactionId}', [FraudController::class, 'verifyFlutterwave']);
    Route::post('/velocity', [FraudController::class, 'velocity']);
    // PRD step 148 canonical paths (aliases of the two above).
    Route::post('/velocity-check', [FraudController::class, 'velocity']);
    Route::post('/duplicate-tickets', [FraudController::class, 'duplicateTickets']);
    Route::post('/detect-duplicate-tickets', [FraudController::class, 'duplicateTickets']);
    Route::post('/device', [FraudController::class, 'deviceFingerprint']);
    Route::post('/ip', [FraudController::class, 'ipReputation']);
    Route::get('/event/{id}', [FraudController::class, 'eventDetails']);
});

// Admin fraud management — canonical alerts contract + legacy endpoints.
// PRD step 148: 20/min per user.
Route::middleware(['bearer', 'role:admin', 'throttle:fraud-admin'])->prefix('admin/fraud')->group(function () {
    Route::get('/alerts', [AdminFraudController::class, 'alerts']);
    Route::get('/alerts/{id}', [AdminFraudController::class, 'alert'])->whereUuid('id');
    Route::patch('/alerts/{id}/review', [AdminFraudController::class, 'review'])->whereUuid('id')->middleware('throttle:fraud-review');
    // PRD 275 literal path: POST review-transaction {fraudEventId, decision, notes?} (10/min)
    Route::post('/review-transaction', [AdminFraudController::class, 'reviewTransaction'])->middleware('throttle:fraud-review');
    Route::get('/stats', [AdminFraudController::class, 'stats']);
    // Legacy (kept working for older dashboard builds)
    Route::get('/flagged-transactions', [AdminFraudController::class, 'flaggedTransactions']);
    Route::get('/transaction-details/{fraudEventId}', [AdminFraudController::class, 'transactionDetails']);
});

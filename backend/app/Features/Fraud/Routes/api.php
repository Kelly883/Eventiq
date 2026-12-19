<?php

use App\Features\Fraud\Http\Controllers\AdminFraudController;
use App\Features\Fraud\Http\Controllers\FraudController;
use Illuminate\Support\Facades\Route;

// Fraud tooling exposes payment-gateway transaction lookups and cross-user
// velocity data — restricted to admins.
Route::middleware(['bearer', 'role:admin', 'throttle:discovery'])->prefix('fraud')->group(function () {
    Route::post('/detect', [FraudController::class, 'detect']);
    Route::get('/transactions/paystack/{reference}', [FraudController::class, 'verifyPaystack']);
    Route::get('/transactions/flutterwave/{transactionId}', [FraudController::class, 'verifyFlutterwave']);
    Route::post('/velocity', [FraudController::class, 'velocity']);
    Route::post('/duplicate-tickets', [FraudController::class, 'duplicateTickets']);
    Route::post('/device', [FraudController::class, 'deviceFingerprint']);
    Route::post('/ip', [FraudController::class, 'ipReputation']);
    Route::get('/event/{id}', [FraudController::class, 'eventDetails']);
});

// Admin fraud management — canonical alerts contract + legacy endpoints
Route::middleware(['bearer', 'role:admin'])->prefix('admin/fraud')->group(function () {
    Route::get('/alerts', [AdminFraudController::class, 'alerts']);
    Route::get('/alerts/{id}', [AdminFraudController::class, 'alert'])->whereUuid('id');
    Route::patch('/alerts/{id}/review', [AdminFraudController::class, 'review'])->whereUuid('id');
    Route::get('/stats', [AdminFraudController::class, 'stats']);
    // Legacy (kept working for older dashboard builds)
    Route::get('/flagged-transactions', [AdminFraudController::class, 'flaggedTransactions']);
    Route::get('/transaction-details/{fraudEventId}', [AdminFraudController::class, 'transactionDetails']);
});

<?php

use Illuminate\Support\Facades\Route;
use App\Features\Refunds\Controllers\RefundController;
use App\Features\Refunds\Controllers\AdminRefundController;

// Guest token issuance (generic 202, emailed link; no enumeration)
Route::middleware(['throttle:5,60'])->post('/refunds/guest-token', [RefundController::class, 'requestGuestToken']);

// User refund routes
Route::middleware(['bearer', 'throttle:refund-request'])->prefix('refunds')->group(function () {
    Route::post('/request', [RefundController::class, 'requestRefund']);
});

Route::middleware(['bearer', 'throttle:refund-status'])->prefix('refunds')->group(function () {
    Route::get('/status/{id}', [RefundController::class, 'getStatus']);
    Route::get('/by-ticket/{ticketId}', [RefundController::class, 'latestByTicket']);
    Route::get('/eligibility/{ticketId}', [RefundController::class, 'eligibility']);
    Route::post('/{id}/appeal', [RefundController::class, 'appeal'])->middleware('throttle:refund-appeal');
});

// Admin refund routes
Route::middleware(['bearer', 'role:admin'])->prefix('admin/refunds')->group(function () {
    Route::get('/', [AdminRefundController::class, 'index'])->middleware('throttle:admin-refunds-read');
    Route::get('/export', [AdminRefundController::class, 'export'])->middleware('throttle:admin-refunds-export');
    Route::get('/{id}', [AdminRefundController::class, 'show'])->middleware('throttle:admin-refunds-read');
    Route::put('/{id}/approve', [AdminRefundController::class, 'approve'])->middleware('throttle:admin-refunds-write');
    Route::put('/{id}/reject', [AdminRefundController::class, 'reject'])->middleware('throttle:admin-refunds-write');
    Route::post('/{id}/retry', [AdminRefundController::class, 'retry'])->middleware('throttle:admin-refunds-write');
});

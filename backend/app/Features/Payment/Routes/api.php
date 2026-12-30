<?php

use Illuminate\Support\Facades\Route;
use App\Features\Payment\Controllers\PaystackController;
use App\Features\Payment\Controllers\FlutterwaveController;
use App\Features\Payment\Controllers\PaystackCallbackController;
use App\Features\Payment\Controllers\FlutterwaveCallbackController;
use App\Features\Payment\Http\Controllers\OrganizerPayoutMethodController;
use App\Features\Payment\Http\Controllers\ResolvePayoutAccountController;
use App\Features\Payment\Controllers\PaymentMethodController;
use App\Features\Payment\Controllers\OrganizerPaymentSettingsController;
use App\Features\Payment\Controllers\TransactionController;

// Payment gateway endpoints.
// Webhooks are unauthenticated by nature (called by the payment provider).
// There are deliberately NO unauthenticated initialize/verify endpoints:
// checkout goes through authenticated POST /checkout/create-payment-intent
// (server-priced), and verification happens via signed webhooks/callbacks.
// The former POST /payments/{paystack,flutterwave}/initialize|verify let
// anyone initialise/verify arbitrary amounts/references with no auth and
// had no frontend/backend callers, so they were removed.
// Callback endpoints are called by the payment provider after user completes payment.

Route::post('/payments/paystack/webhook', [PaystackController::class, 'webhook'])->middleware('throttle:webhooks');
Route::post('/payments/flutterwave/webhook', [FlutterwaveController::class, 'webhook'])->middleware('throttle:webhooks');

// Throttled: each hit triggers a gateway verify API call.
Route::get('/payments/paystack/callback', [PaystackCallbackController::class, 'handle'])->middleware('throttle:30,1');
Route::get('/payments/flutterwave/callback', [FlutterwaveCallbackController::class, 'handle'])->middleware('throttle:30,1');

// Organizer payout methods (auth + organizer role enforced)
Route::middleware(['bearer', 'role:organizer'])->prefix('organizer/payout-methods')->group(function () {
    Route::get('/', [OrganizerPayoutMethodController::class, 'index']);
    Route::post('/', [OrganizerPayoutMethodController::class, 'store'])->middleware('throttle:payment-method-write');
    // Read-only holder-name lookup for the add-account form (debounced
    // in the UI). Own limiter: gateway resolve is billable and
    // account-name probing must stay slow.
    Route::post('/resolve-account', ResolvePayoutAccountController::class)->middleware('throttle:payout-account-resolve');
    Route::post('/{id}/verify', [OrganizerPayoutMethodController::class, 'verify'])->where('id', '[0-9]{1,18}')->middleware('throttle:payment-method-write');
    Route::delete('/{id}', [OrganizerPayoutMethodController::class, 'destroy'])->where('id', '[0-9]{1,18}')->middleware('throttle:payment-method-write');
});

// Saved-method charge completion (OTP/PIN/phone/birthday submit, pending
// poll). Strictly rate-limited: OTP guessing must be expensive.
Route::middleware(['bearer', 'throttle:payment-action'])
    ->post('/user/payment-methods/charges/{paymentId}/submit-action', \App\Features\Payment\Controllers\SavedMethodChargeActionController::class)->whereUuid('paymentId');

// User payment methods. PRD step 162 (Stripe-shaped) maps onto these
// canonical Paystack/Flutterwave routes: GET/POST /user/payment-methods,
// DELETE /user/payment-methods/{id}, POST /user/payment-methods/{id}/set-default.
// Saved chargeable tokens are captured server-side from verified gateway
// payments (PaymentMethodCaptureService); a client-created row is never
// reusable/chargeable. Organizer "connect" is payout-methods onboarding +
// read-only payment-settings below; there is no Stripe Connect redirect.
Route::middleware('bearer')->prefix('user/payment-methods')->group(function () {
    Route::get('/', [PaymentMethodController::class, 'index'])->middleware('throttle:payment-method-read');
    Route::post('/', [PaymentMethodController::class, 'store'])->middleware('throttle:payment-method-write');
    Route::get('/{id}', [PaymentMethodController::class, 'show'])->middleware('throttle:payment-method-read');
    Route::put('/{id}', [PaymentMethodController::class, 'update'])->middleware('throttle:payment-method-write');
    Route::delete('/{id}', [PaymentMethodController::class, 'destroy'])->middleware('throttle:payment-method-write');
    Route::post('/{id}/set-default', [PaymentMethodController::class, 'setDefault'])->middleware('throttle:payment-method-set-default');
});

// Organizer payment settings (auth + organizer role enforced).
// Read-only: gateway subaccount/recipient config + connect status are managed
// through onboarding, not by the organizer. No writable endpoint is exposed.
Route::middleware(['bearer', 'role:organizer'])->prefix('organizer/payment-settings')->group(function () {
    Route::get('/', [OrganizerPaymentSettingsController::class, 'index'])->middleware('throttle:organizer-payment-settings');
});

// User transaction history
Route::middleware('bearer')->prefix('user/transactions')->group(function () {
    Route::get('/', [TransactionController::class, 'history']);
    Route::get('/{id}', [TransactionController::class, 'show'])->whereUuid('id');
});

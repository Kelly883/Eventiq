<?php

use App\Features\OrganizerOnboarding\Controllers\AdminOrganizerVerificationController;
use App\Features\OrganizerOnboarding\Controllers\OrganizerKycController;
use App\Features\OrganizerOnboarding\Controllers\OrganizerOnboardingController;
use Illuminate\Support\Facades\Route;

// Self-service organizer onboarding + verification. `bearer` accepts
// the custom login token and Sanctum sessions, same as the organizer
// profile routes. Registered before OrganizerProfile routes in
// routes/api.php so /organizers/become and /organizers/me/verification
// can never be captured by a wildcard.
Route::middleware('bearer')->group(function () {
    Route::post('/organizers/become', [OrganizerOnboardingController::class, 'become'])
        ->middleware('throttle:organizer-become');
    Route::get('/organizers/me/verification', [OrganizerOnboardingController::class, 'verificationStatus'])
        ->middleware('throttle:organizer-verification-read');
    Route::post('/organizers/me/verification/phone/request', [OrganizerOnboardingController::class, 'requestPhoneVerification'])
        ->middleware('throttle:organizer-verification-otp');
    Route::post('/organizers/me/verification/phone/confirm', [OrganizerOnboardingController::class, 'confirmPhoneVerification'])
        ->middleware('throttle:organizer-verification-otp');
    Route::post('/organizers/me/verification/bank', [OrganizerOnboardingController::class, 'verifyBank'])
        ->middleware('throttle:organizer-verification-bank');
    Route::post('/organizers/me/verification/identity', [OrganizerKycController::class, 'identity'])
        ->middleware('throttle:organizer-verification-kyc');
    Route::post('/organizers/me/verification/business', [OrganizerKycController::class, 'business'])
        ->middleware('throttle:organizer-verification-kyc');
});

// Admin organizer verification console — same guard stack as the main
// admin console in routes/admin.php.
Route::middleware(['bearer', 'role:admin', 'throttle:admin'])->prefix('admin')->group(function () {
    Route::get('/organizers', [AdminOrganizerVerificationController::class, 'index']);
    Route::post('/organizers/{id}/verification', [AdminOrganizerVerificationController::class, 'action'])
        ->where('id', '[0-9]{1,18}')
        ->middleware('throttle:admin-write');
    Route::get('/organizers/verification-checks', [AdminOrganizerVerificationController::class, 'checks']);
    Route::post('/organizers/{id}/verification-checks/{checkId}/review', [AdminOrganizerVerificationController::class, 'reviewCheck'])
        ->where(['id' => '[0-9]{1,18}', 'checkId' => '[0-9]{1,18}'])
        ->middleware('throttle:admin-write');
});

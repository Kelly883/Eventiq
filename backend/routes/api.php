<?php

use Illuminate\Support\Facades\Route;
use App\Http\Controllers\AuthController;
use App\Http\Controllers\Admin\RoleController;
use App\Http\Controllers\Admin\PermissionController;
use App\Http\Controllers\Organizer\EventController;
use App\Http\Controllers\Public\EventController as PublicEventController;
use App\Http\Controllers\Public\NewsletterController;
use App\Features\Ticketing\Controllers\EventTicketingController;
use App\Features\Pricing\Controllers\PricingWindowController;
use App\Features\Pricing\Controllers\PricingController;
use App\Features\Delivery\Controllers\DeliveryController;
use App\Http\Controllers\FavoriteController;
use App\Http\Controllers\AttendeeAccountController;

// Include Push Notifications routes
require base_path('app/Features/PushNotifications/Routes/api.php');

// Include Public Event API routes
require base_path('app/Features/Public/Routes/api.php');

// Include QR Code Ticketing routes
require base_path('app/Features/QRCodeTicketing/Routes/api.php');

// Include Check-In routes
require base_path('app/Features/CheckIn/Routes/api.php');

// Include Email Notifications routes
require base_path('app/Features/EmailNotifications/Routes/api.php');

// Include Inventory routes
require base_path('app/Features/Inventory/Routes/api.php');

// Include Checkout routes
require base_path('app/Features/Checkout/Routes/api.php');

// Include Organizer Onboarding routes (become + verification + admin
// organizer console). Before OrganizerProfile so /organizers/become
// and /organizers/me/verification win over any wildcard.
require base_path('app/Features/OrganizerOnboarding/Routes/api.php');

// Include Organizer Profile routes
require base_path('app/Features/OrganizerProfile/Routes/api.php');

// Include Refunds routes
require base_path('app/Features/Refunds/Routes/api.php');

// Include Payouts routes
require base_path('app/Features/Payouts/Routes/api.php');

// Include Analytics routes
require base_path('app/Features/Analytics/Routes/api.php');

// Include Dashboard routes
require base_path('app/Features/Dashboard/Routes/api.php');

// Include Events Calendar routes
require base_path('app/Features/EventsCalendar/Routes/api.php');

// Include Compliance routes
require base_path('app/Features/Compliance/Routes/api.php');

// Include Fraud detection routes
require base_path('app/Features/Fraud/Routes/api.php');

// Include Notifications inbox routes
require base_path('app/Features/Notifications/Routes/api.php');


// Include Admin routes (platform management)
require base_path('routes/admin.php');

// Include Payment routes
require base_path('app/Features/Payment/Routes/api.php');

// Include OfflineSync routes
require base_path('app/Features/OfflineSync/Routes/api.php');

// Include API Keys routes

// Include Accessibility routes
require base_path('app/Features/Accessibility/Routes/api.php');

// Include Localization routes

// Include Developer portal routes
require base_path('app/Features/ApiKeys/Routes/developer-api.php');
require base_path('app/Features/Localization/Routes/api.php');
require base_path('app/Features/ApiKeys/Routes/api.php');




// Public routes
Route::post('/auth/register', [AuthController::class, 'register'])->middleware('throttle:auth');
// Login limiting lives inside AuthController (tight failure bounds
// plus generous total-attempt bounds), so no throttle middleware here.
Route::post('/auth/login', [AuthController::class, 'login']);
Route::post('/csp-report', [\App\Http\Controllers\CspReportController::class, 'store'])->middleware('throttle:60,1');
Route::post('/auth/forgot-password', [AuthController::class, 'forgotPassword'])->middleware('throttle:forgot-password');
Route::post('/auth/reset-password', [AuthController::class, 'resetPassword'])->middleware('throttle:auth');
Route::post('/auth/reset-password/validate', [AuthController::class, 'validateResetToken'])->middleware('throttle:auth');
Route::post('/auth/admin-setup', [App\Http\Controllers\AdminSetupController::class, 'store'])->middleware('throttle:admin-setup');
Route::get('/auth/admin-setup', [App\Http\Controllers\AdminSetupController::class, 'index'])->middleware('throttle:admin-setup-check');

// Protected routes — support both Sanctum sessions and Bearer tokens.
Route::middleware('bearer')->group(function () {
    Route::get('/auth/me', [AuthController::class, 'me']);
    Route::post('/auth/logout', [AuthController::class, 'logout']);
    Route::get('/auth/2fa/status', [\App\Http\Controllers\TwoFactorController::class, 'status']);
    Route::post('/auth/2fa/setup', [\App\Http\Controllers\TwoFactorController::class, 'setup'])->middleware('throttle:10,1');
    Route::post('/auth/2fa/confirm', [\App\Http\Controllers\TwoFactorController::class, 'confirm'])->middleware('throttle:10,1');
    Route::post('/auth/2fa/disable', [\App\Http\Controllers\TwoFactorController::class, 'disable'])->middleware('throttle:10,1');
    Route::get('/admin/csp-reports', [\App\Http\Controllers\CspReportController::class, 'summary'])->middleware('role:admin');

    // User-facing permission routes
    Route::post('/permissions/request', [PermissionController::class, 'submitPermissionRequest']);
    // Step 191: own role/permissions + own access requests.
    Route::get('/users/me/permissions', [PermissionController::class, 'myPermissions']);
    Route::get('/users/me/permission-requests', [PermissionController::class, 'myPermissionRequests']);

    // Favorites/Wishlist routes
    Route::prefix('favorites')->group(function () {
        Route::get('/', [FavoriteController::class, 'index'])->middleware('throttle:60,1');
        Route::get('/ids', [FavoriteController::class, 'ids'])->middleware('throttle:60,1');
        Route::post('/', [FavoriteController::class, 'store']);
        Route::delete('/{eventId}', [FavoriteController::class, 'destroy'])->where('eventId', '[0-9]{1,18}');
        Route::get('/{eventId}/check', [FavoriteController::class, 'check'])->where('eventId', '[0-9]{1,18}');
    });

    // Venue door-staff routes (assigned/own/admin scoped; staff
    // assignment managed by the event organizer or an admin).
    Route::prefix('venue')->group(function () {
        Route::get('/events', [\App\Http\Controllers\Venue\VenueStaffController::class, 'events']);
        Route::get('/events/{eventId}', [\App\Http\Controllers\Venue\VenueStaffController::class, 'event'])->where('eventId', '[0-9]{1,18}');
        Route::get('/events/{eventId}/staff', [\App\Http\Controllers\Venue\VenueStaffController::class, 'staff'])->where('eventId', '[0-9]{1,18}');
        Route::post('/events/{eventId}/staff', [\App\Http\Controllers\Venue\VenueStaffController::class, 'assign'])->where('eventId', '[0-9]{1,18}')->middleware('throttle:10,1');
        Route::delete('/events/{eventId}/staff/{userId}', [\App\Http\Controllers\Venue\VenueStaffController::class, 'unassign'])->where('eventId', '[0-9]{1,18}')->whereUuid('userId');
    });

    // Organizer routes
    Route::prefix('organizer')->group(function () {
        // Organizer profile: served by OrganizerProfileController
        // (app/Features/OrganizerProfile/Routes/api.php). The legacy
        // empty OrganizerController stubs that used to be registered
        // here shadowed it and returned empty 200s.

        // Organizer events — PRD 272 per-method limits per organizer:
        // list 30/min, show 60/min, update 10/min, delete 10/min,
        // create 10/min (below), banner 5/min (below).
        Route::apiResource('events', EventController::class)->except(['store'])
            ->parameters(['events' => 'id'])
            ->middlewareFor('index', 'throttle:organizer-events-list')
            ->middlewareFor('show', 'throttle:organizer-events')
            ->middlewareFor('update', 'throttle:organizer-events-write')
            ->middlewareFor('destroy', 'throttle:organizer-events-delete');
        Route::post('events', [EventController::class, 'store'])->middleware('throttle:organizer-events-create');
        Route::post('events/{eventId}/upload-banner', [EventController::class, 'uploadBanner'])->middleware('throttle:organizer-banner');
        Route::post('events/{eventId}/restore', [EventController::class, 'restore'])->middleware('throttle:organizer-events');

        // Event ticketing — supports both PUT and PATCH per spec (ticketTiers sync)
        Route::prefix('events/{eventId}')->group(function () {
            Route::match(['put', 'patch'], '/ticketing', [EventTicketingController::class, 'update'])
                ->middleware('throttle:ticket-tier-update');

            // Event pricing (organizer)
            Route::middleware('throttle:organizer-pricing')->group(function () {
                Route::get('pricing-windows', [PricingWindowController::class, 'index']);
                Route::get('pricing-windows/{pricing_window}', [PricingWindowController::class, 'show'])->whereUuid('pricing_window');
            });
            Route::middleware('throttle:organizer-pricing-write')->group(function () {
                Route::post('pricing-windows', [PricingWindowController::class, 'store']);
                Route::match(['put', 'patch'], 'pricing-windows/{pricing_window}', [PricingWindowController::class, 'update'])->whereUuid('pricing_window');
                Route::delete('pricing-windows/{pricing_window}', [PricingWindowController::class, 'destroy'])->whereUuid('pricing_window');
                Route::post('pricing-windows/{pricing_window}/restore', [PricingWindowController::class, 'restore'])->whereUuid('pricing_window');
            });
            Route::get('pricing/preview', [PricingWindowController::class, 'preview'])->middleware('throttle:organizer-pricing-preview');
        });
    });
});

// Public event pricing (attendee). whereNumber: a non-numeric id is a
// routing 404, never a 500 from a typed controller parameter.
Route::get('/events/{event}/pricing', [PricingController::class, 'show'])
    ->where('event', '[0-9]{1,18}')
    ->middleware('throttle:discovery');

// Public event discovery (homepage, anonymous browsing) -- was entirely
// missing; frontend/src/features/homepage/hooks/useHomepageData.js has
// been calling these paths already, every request 404ing invisibly.
// event-ticketing-prd-export's EventBrowsePage/CategoryBrowsePage specs
// both call for "Rate limit 30/min per IP to prevent scraping" -- applied
// here via the 'discovery' limiter registered in AppServiceProvider.
Route::get('/events/{event}/banner', [\App\Http\Controllers\Organizer\EventController::class, 'showBanner'])
    ->where('event', '[0-9]{1,18}')
    ->middleware('throttle:discovery');

Route::middleware('throttle:discovery')->group(function () {
    Route::get('/events', [PublicEventController::class, 'index']);
    Route::get('/categories', [PublicEventController::class, 'categories']);
    Route::get('/homepage', [PublicEventController::class, 'homepage']);
    Route::get('/events/{event}', [PublicEventController::class, 'show'])->where('event', '[0-9]{1,18}');
    // Canonical related-events endpoint (Features /api/public/events/{id}/related
    // remains as a legacy alias with the same published/upcoming rules).
    Route::get('/events/{event}/related', [PublicEventController::class, 'related'])->where('event', '[0-9]{1,18}');
    Route::post('/newsletter/subscribe', [NewsletterController::class, 'subscribe']);
    Route::get('/newsletter/confirm/{token}', [NewsletterController::class, 'confirm'])->where('token', '[A-Za-z0-9]{32,128}');
});

// Public organizer profile is handled in OrganizerProfile Routes (with isPublic + rate limit)
// Ticket Delivery Endpoints
Route::middleware('bearer')->group(function () {
    // User delivery routes
    Route::prefix('tickets')->group(function () {
        Route::get('/{ticketId}/delivery-status', [\App\Features\Delivery\Controllers\DeliveryController::class, 'status'])->middleware('throttle:delivery-status');
        Route::post('/{ticketId}/resend-delivery', [\App\Features\Delivery\Controllers\DeliveryController::class, 'resend'])->middleware('throttle:delivery-resend');
    });

    // Admin delivery routes (dashboard backend; see
    // AdminDeliveryController for the response contract)
    Route::middleware(['role:admin', 'throttle:admin-delivery'])->prefix('admin/delivery')->group(function () {
        Route::get('/events', [\App\Features\Delivery\Controllers\AdminDeliveryController::class, 'index']);
        Route::get('/stats', [\App\Features\Delivery\Controllers\AdminDeliveryController::class, 'stats']);
        Route::get('/events/{id}', [\App\Features\Delivery\Controllers\AdminDeliveryController::class, 'show']);
        Route::post('/events/{id}/resend', [\App\Features\Delivery\Controllers\AdminDeliveryController::class, 'resend'])
            ->middleware('throttle:delivery-resend');
        Route::post('/events/{id}/retry', [\App\Features\Delivery\Controllers\AdminDeliveryController::class, 'retry'])
            ->middleware('throttle:delivery-resend');
        // Aliases
        Route::get('/', [\App\Features\Delivery\Controllers\AdminDeliveryController::class, 'index']);
        Route::get('/{id}', [\App\Features\Delivery\Controllers\AdminDeliveryController::class, 'show']);
    });

    // User dashboard routes
    Route::prefix('users/me')->group(function () {
        // Attendee account / settings (canonical contract)
        Route::get('/profile', [AttendeeAccountController::class, 'profile']);
        Route::patch('/profile', [AttendeeAccountController::class, 'updateProfile']);
        Route::post('/avatar', [AttendeeAccountController::class, 'uploadAvatar'])->middleware('throttle:organizer-avatar');
        Route::post('/email/change', [AttendeeAccountController::class, 'changeEmail'])->middleware('throttle:auth');
        Route::post('/email/verify', [AttendeeAccountController::class, 'verifyEmail'])->middleware('throttle:auth');
        Route::post('/password', [AttendeeAccountController::class, 'changePassword'])->middleware('throttle:auth');
        Route::get('/sessions', [AttendeeAccountController::class, 'sessions']);
        Route::delete('/sessions/{id}', [AttendeeAccountController::class, 'destroySession']);
        Route::get('/orders', [AttendeeAccountController::class, 'orders']);
        Route::get('/export', [AttendeeAccountController::class, 'export'])->middleware('throttle:5,1');
        Route::get('/notification-preferences', [AttendeeAccountController::class, 'notificationPreferences']);
        Route::patch('/notification-preferences', [AttendeeAccountController::class, 'updateNotificationPreferences']);
        // PRD 203 DeliverySettingsPage: methods/timing/notifications/backup.
        Route::get('/delivery-settings', [\App\Features\Delivery\Controllers\DeliverySettingsController::class, 'show']);
        Route::patch('/delivery-settings', [\App\Features\Delivery\Controllers\DeliverySettingsController::class, 'update']);
        // PRD 259: delivery email/phone verification codes.
        Route::post('/delivery-settings/email-verification', [\App\Features\Delivery\Controllers\DeliverySettingsController::class, 'requestEmailVerification'])->middleware('throttle:delivery-verification');
        Route::post('/delivery-settings/email-verification/confirm', [\App\Features\Delivery\Controllers\DeliverySettingsController::class, 'confirmEmailVerification'])->middleware('throttle:delivery-verification');
        Route::post('/delivery-settings/phone-verification', [\App\Features\Delivery\Controllers\DeliverySettingsController::class, 'requestPhoneVerification'])->middleware('throttle:delivery-verification');
        Route::post('/delivery-settings/phone-verification/confirm', [\App\Features\Delivery\Controllers\DeliverySettingsController::class, 'confirmPhoneVerification'])->middleware('throttle:delivery-verification');
        // Unregister ONLY this device's push token (logout path);
        // other devices keep receiving pushes.
        Route::delete('/push-tokens', [App\Features\PushNotifications\Controllers\DeviceTokenManagementController::class, 'destroy']);
        Route::delete('/', [AttendeeAccountController::class, 'destroy'])->middleware('throttle:auth');

        Route::get('/dashboard-overview', [\App\Features\Checkout\Http\Controllers\MyTicketsController::class, 'dashboardOverview'])->middleware('throttle:dashboard-overview');
        Route::get('/dashboard-preferences', [\App\Features\Checkout\Http\Controllers\MyTicketsController::class, 'dashboardPreferences'])->middleware('throttle:dashboard-preferences');
        Route::patch('/dashboard-preferences', [\App\Features\Checkout\Http\Controllers\MyTicketsController::class, 'updateDashboardPreferences'])->middleware('throttle:dashboard-preferences-write');
    });

    // My tickets route
    Route::get('/my-tickets', [\App\Features\Checkout\Http\Controllers\MyTicketsController::class, 'index'])->middleware('throttle:my-tickets');

    // Ticket details route
    Route::get('/tickets/{ticketId}/details', [\App\Features\Checkout\Http\Controllers\MyTicketsController::class, 'ticketDetails'])->middleware('throttle:ticket-details');

    // Health-check for user-facing ticket/dashboard endpoints
    Route::get('/health/tickets', function () {
        return response()->json([
            'status' => 'ok',
            'endpoints' => [
                'GET /api/my-tickets' => 'requires authentication',
                'GET /api/users/me/dashboard-overview' => 'requires authentication',
                'GET /api/users/me/dashboard-preferences' => 'requires authentication',
                'PATCH /api/users/me/dashboard-preferences' => 'requires authentication',
                'GET /api/tickets/{ticketId}/details' => 'requires authentication',
            ],
        ]);
    });

    // Check-in analytics route
    Route::get('/organizer/events/{eventId}/check-in-analytics', [\App\Features\QRCodeTicketing\Controllers\TicketCheckInController::class, 'checkInAnalytics'])->middleware('throttle:qr-analytics');
});

// Admin routes
Route::middleware(['bearer', 'role:admin', 'throttle:admin'])->prefix('admin')->group(function () {
    // whereNumber: a non-numeric id is a routing 404, never a
    // Postgres invalid-input 500 from implicit binding.
    Route::apiResource('roles', RoleController::class)->where(['role' => '[0-9]{1,18}'])->middleware('throttle:admin-write');
    Route::post('roles/{role}/assign', [RoleController::class, 'assignRole'])->where('role', '[0-9]{1,18}')->middleware('throttle:admin-write');
    Route::post('roles/{role}/remove', [RoleController::class, 'removeRole'])->where('role', '[0-9]{1,18}')->middleware('throttle:admin-write');

    Route::get('permissions', [PermissionController::class, 'index']);
    Route::put('roles/{roleId}/permissions', [PermissionController::class, 'updateRolePermissions'])->where('roleId', '[0-9]{1,18}')->middleware('throttle:admin-write');
    Route::get('audit-log', [PermissionController::class, 'auditLog']);
    Route::get('permission-requests', [PermissionController::class, 'getPermissionRequests']);
    Route::post('permission-requests/{request}/approve', [PermissionController::class, 'approvePermissionRequest'])->where('request', '[0-9]{1,18}')->middleware('throttle:admin-write');
    Route::post('permission-requests/{request}/reject', [PermissionController::class, 'rejectPermissionRequest'])->where('request', '[0-9]{1,18}')->middleware('throttle:admin-write');
});

// Offline sync routes
Route::middleware('bearer')->group(function () {
    Route::middleware('throttle:30,1')->patch('/notifications/device-tokens/{token}/offline-status', [App\Features\PushNotifications\Controllers\DeviceTokenController::class, 'updateOfflineStatus']);
    Route::middleware('throttle:10,1')->get('/me/tickets/for-offline-sync', [App\Features\OfflineSync\Controllers\OfflineSyncController::class, 'getTicketsForOfflineSync']);
    Route::post('/me/device-token/rotate', [App\Features\PushNotifications\Controllers\DeviceTokenController::class, 'rotate'])->middleware('throttle:5,1');
});

// Device token routes (user-facing)
Route::middleware(['bearer', 'throttle:push-device-token'])->group(function () {
    Route::post('/notifications/device-tokens', [App\Features\PushNotifications\Controllers\DeviceTokenManagementController::class, 'register']);
    Route::delete('/notifications/device-tokens', [App\Features\PushNotifications\Controllers\DeviceTokenManagementController::class, 'destroy']);
    // PRD 214 device page: list/edit/remove own registered devices.
    Route::get('/notifications/device-tokens', [App\Features\PushNotifications\Controllers\DeviceTokenController::class, 'index']);
    Route::patch('/notifications/device-tokens/{id}', [App\Features\PushNotifications\Controllers\DeviceTokenController::class, 'updateDevice'])->whereUuid('id');
    Route::delete('/notifications/device-tokens/{id}', [App\Features\PushNotifications\Controllers\DeviceTokenController::class, 'destroyDevice'])->whereUuid('id');
});

// Push template routes live in app/Features/PushNotifications/Routes/api.php

// Public API integration routes are protected by API keys.
Route::middleware(['api.key', 'throttle:public-api'])->prefix('v1')->group(function () {
    Route::get('/events', function (\Illuminate\Http\Request $request) {
        abort_unless(in_array('events:read', $request->attributes->get('api_key_scopes', []), true), 403);

        $perPage = max(1, min((int) $request->query('per_page', 20), 100));

        // Public API surface: same visibility as GraphQL events
        // (published + public + verified public organizer). A key is
        // scoped to its own organizer; an organizer_id filter naming
        // anyone else therefore matches nothing, never their events.
        $query = \App\Models\Event::query()
            ->where('organizer_id', $request->attributes->get('organizer')->id)
            ->where('status', 'published')
            ->where('is_public', true)
            ->whereExists(function ($q) {
                $q->selectRaw('1')
                    ->from('organizers')
                    ->whereRaw('organizers.id = events.organizer_id')
                    ->where('organizers.isPublic', true)
                    ->where('organizers.verificationStatus', 'verified');
            });
        if ($request->filled('organizer_id')) {
            $query->where('organizer_id', $request->query('organizer_id'));
        }

        return \App\Http\Resources\EventResource::collection(
            $query->latest()->paginate($perPage)
        );
    });
});

<?php

use Illuminate\Support\Facades\Route;
use App\Features\admin\Controllers\AdminApprovalController;
use App\Features\admin\Controllers\AdminDashboardController;
use App\Features\admin\Controllers\AdminUserController;
use App\Features\admin\Controllers\AdminEventController;
use App\Features\admin\Controllers\AdminPaymentController;
use App\Features\admin\Controllers\AdminTicketController;
use App\Features\admin\Controllers\AdminSettingController;
use App\Features\admin\Controllers\AdminAuditLogController;

// Main admin console. Auth is `bearer` — the custom session token
// issued by POST /auth/login (Sanctum tokens/cookies also pass).
// This group previously used auth:sanctum only, so a real login
// token got 401 on every console endpoint while tests minting
// Sanctum tokens stayed green.
Route::middleware(['bearer', 'role:admin', 'throttle:admin'])->prefix('admin')->group(function () {
    Route::get('/dashboard', [AdminDashboardController::class, 'index']);
    Route::get('/dashboard/overview', [AdminDashboardController::class, 'overview'])->middleware('throttle:admin-dashboard');
    Route::get('/dashboard/activity-feed', [AdminDashboardController::class, 'activityFeed'])->middleware('throttle:admin-activity-feed');
    Route::get('/dashboard/alerts', [AdminDashboardController::class, 'alerts'])->middleware('throttle:admin-alerts');
    Route::get('/dashboard/metrics', [AdminDashboardController::class, 'metrics']);
    Route::get('/users', [AdminUserController::class, 'index']);
    Route::get('/users/{id}', [AdminUserController::class, 'show'])->whereUuid('id');
    Route::patch('/users/{id}', [AdminUserController::class, 'update'])->whereUuid('id')->middleware('throttle:admin-write');
    Route::post('/users/bulk', [AdminUserController::class, 'bulk'])->middleware('throttle:admin-write');
    Route::post('/users/{id}/suspend', [AdminUserController::class, 'suspend'])->whereUuid('id')->middleware('throttle:admin-write');
    Route::post('/users/{id}/unsuspend', [AdminUserController::class, 'unsuspend'])->whereUuid('id')->middleware('throttle:admin-write');
    Route::get('/events', [AdminEventController::class, 'index']);
    Route::get('/events/{id}', [AdminEventController::class, 'show'])->where('id', '[0-9]{1,18}');
    Route::post('/events/bulk', [AdminEventController::class, 'bulk'])->middleware('throttle:admin-write');
    Route::post('/events/{id}/flag', [AdminEventController::class, 'flag'])->where('id', '[0-9]{1,18}')->middleware('throttle:admin-write');
    Route::post('/events/{id}/unflag', [AdminEventController::class, 'unflag'])->where('id', '[0-9]{1,18}')->middleware('throttle:admin-write');
    Route::post('/events/{id}/approve', [AdminEventController::class, 'approve'])->where('id', '[0-9]{1,18}')->middleware('throttle:admin-write');
    Route::post('/events/{id}/reject-review', [AdminEventController::class, 'rejectReview'])->where('id', '[0-9]{1,18}')->middleware('throttle:admin-write');
    Route::post('/events/{id}/cancel', [AdminEventController::class, 'cancel'])->where('id', '[0-9]{1,18}')->middleware('throttle:admin-write');
    Route::get('/payments', [AdminPaymentController::class, 'list']);
    Route::get('/payments/reconciliation', [AdminPaymentController::class, 'index']);
    Route::get('/settings', [AdminSettingController::class, 'index']);
    Route::get('/settings/{key}', [AdminSettingController::class, 'show']);
    Route::put('/settings/{key}', [AdminSettingController::class, 'update'])->middleware('throttle:admin-write');
    Route::get('/audit-logs', [AdminAuditLogController::class, 'index']);
    Route::get('/tickets', [AdminTicketController::class, 'index']);
    Route::get('/tickets/{id}', [AdminTicketController::class, 'show'])->whereUuid('id');
    Route::post('/tickets/{id}/purge', [AdminTicketController::class, 'purge'])->whereUuid('id')->middleware('throttle:admin-write');

    // Maker-checker approvals (admin creation, purge, destructive
    // settings, role deletion, event cancel with sales).
    Route::get('/approvals', [AdminApprovalController::class, 'index']);
    Route::post('/approvals/{id}/approve', [AdminApprovalController::class, 'approve'])->whereUuid('id')->middleware('throttle:admin-write');
    Route::post('/approvals/{id}/reject', [AdminApprovalController::class, 'reject'])->whereUuid('id')->middleware('throttle:admin-write');
});

// Step 137: User Role & Permission Management — 4 admin endpoints (spec)
// All admin-only, IsAdmin middleware + Policy checks inside controller, 10/min per admin where noted
// Uses `bearer` (handles both Sanctum cookie and Bearer token from POST /auth/login)
// Throttle runs AFTER bearer (so it can key by user id) but BEFORE isAdmin
// so even non-admin requests are rate-limited. An outer api throttle (60/min by IP)
// also applies before bearer to stop unauthenticated floods from bypassing.
Route::middleware(['throttle:api', 'bearer'])->prefix('admin')->group(function () {
    // GET /api/admin/users/list — paginated users with roles/permissions (10/min)
    Route::middleware(['throttle:admin-users', 'isAdmin'])->group(function () {
        Route::get('/users/list', [\App\Http\Controllers\Admin\UserManagementController::class, 'listUsers']);
        Route::post('/users/admin-accounts', [\App\Http\Controllers\Admin\UserManagementController::class, 'createAdminAccount'])->middleware('throttle:admin-write');
    });

    // POST /api/admin/roles/assign — assign role to users (10/min)
    Route::middleware(['throttle:admin-roles-assign', 'isAdmin'])->group(function () {
        Route::post('/roles/assign', [\App\Http\Controllers\Admin\UserManagementController::class, 'assignRole'])->middleware('throttle:admin-write');
    });

    // POST /api/admin/permissions/update — grant/revoke permissions (10/min)
    Route::middleware(['throttle:admin-permissions', 'isAdmin'])->group(function () {
        Route::post('/permissions/update', [\App\Http\Controllers\Admin\UserManagementController::class, 'updatePermissions'])->middleware('throttle:admin-write');
    });

    // GET /api/admin/audit-log/list — audit logs sorted desc, filtered (10/min per admin, PRD 271)
    Route::middleware(['throttle:admin-audit-log', 'isAdmin'])->group(function () {
        Route::get('/audit-log/list', [\App\Http\Controllers\Admin\UserManagementController::class, 'auditLogList']);
    });

    // Admin role second-approval flow (four-eyes) — also 10/min per admin
    Route::middleware(['throttle:admin-roles-assign', 'isAdmin'])->group(function () {
        Route::get('/roles/requests', [\App\Http\Controllers\Admin\UserManagementController::class, 'listRoleRequests']);
        Route::post('/roles/requests/{id}/approve', [\App\Http\Controllers\Admin\UserManagementController::class, 'approveRoleRequest'])->whereUuid('id')->middleware('throttle:admin-write');
        Route::post('/roles/requests/{id}/reject', [\App\Http\Controllers\Admin\UserManagementController::class, 'rejectRoleRequest'])->whereUuid('id')->middleware('throttle:admin-write');
    });
});

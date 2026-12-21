<?php

use Illuminate\Support\Facades\Route;
use App\Features\Compliance\Controllers\AuditLogController;
use App\Features\Compliance\Controllers\ComplianceReportController;

Route::middleware(['bearer', 'role:admin', 'throttle:compliance-list'])->prefix('admin/compliance')->group(function () {
    Route::get('/audit-logs', [AuditLogController::class, 'index']);
    // PRD step 158 spellings, same handlers.
    Route::get('/audit-logs/list', [AuditLogController::class, 'index']);
    Route::get('/audit-logs/{logId}/details', [AuditLogController::class, 'show'])->whereUuid('logId');
    Route::get('/audit-logs/summary', [AuditLogController::class, 'summary']);
    Route::get('/audit-logs/export', [AuditLogController::class, 'export'])->middleware('throttle:compliance-export');
    Route::get('/audit-logs/{logId}', [AuditLogController::class, 'show'])->whereUuid('logId');
    Route::post('/audit-logs/bulk-tag', [AuditLogController::class, 'bulkTag'])->middleware('throttle:compliance-bulk-tag');
    Route::get('/reports', [ComplianceReportController::class, 'index']);
    Route::post('/reports/generate', [ComplianceReportController::class, 'generate'])->middleware('throttle:compliance-report-generate');
    # Generation ids are bigints, not UUIDs — whereUuid made every
    # real download 404.
    Route::get('/reports/{reportId}/download', [ComplianceReportController::class, 'download'])->where('reportId', '[0-9]{1,18}');
    Route::get('/reports/{reportId}/preview', [ComplianceReportController::class, 'preview'])->where('reportId', '[0-9]{1,18}');
    Route::delete('/reports/{reportId}', [ComplianceReportController::class, 'destroy'])->where('reportId', '[0-9]{1,18}')->middleware('throttle:compliance-report-generate');
    Route::post('/reports/schedules', [ComplianceReportController::class, 'storeSchedule'])->middleware('throttle:compliance-report-generate');
    Route::delete('/reports/schedules/{scheduleId}', [ComplianceReportController::class, 'destroySchedule'])->where('scheduleId', '[0-9]{1,18}')->middleware('throttle:compliance-report-generate');
    Route::get('/checklist', [ComplianceReportController::class, 'checklist']);
});

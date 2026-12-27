<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Corrective: production /admin/compliance/reports returned 500 with
 * zero definitions (2026-12-27 screenshot). Definitions are static
 * config, so the failure is the unguarded generations-table query in
 * ComplianceReportController::index when production schema diverges
 * from fresh migrations (same divergence class as the missing
 * organizer role / lagging sequences fixed in 2026_12_27_000003).
 * Ensure both compliance report tables and the restricted-scope
 * column exist. Guarded + autocommit (Neon pooler / resumable).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('compliance_report_generations')) {
            Schema::create('compliance_report_generations', function (Blueprint $table) {
                $table->id();
                $table->string('report_code');
                $table->string('status')->default('queued');
                $table->uuid('requested_by')->nullable();
                $table->json('filters')->nullable();
                $table->string('result_location')->nullable();
                $table->text('error_message')->nullable();
                $table->boolean('includes_restricted')->default(true);
                $table->timestamps();
            });
        } elseif (! Schema::hasColumn('compliance_report_generations', 'includes_restricted')) {
            Schema::table('compliance_report_generations', function (Blueprint $table) {
                $table->boolean('includes_restricted')->default(true);
            });
        }

        if (! Schema::hasTable('compliance_report_schedules')) {
            Schema::create('compliance_report_schedules', function (Blueprint $table) {
                $table->id();
                $table->string('report_code', 64);
                $table->string('frequency', 16);
                $table->json('filters')->nullable();
                $table->uuid('requested_by')->nullable();
                $table->boolean('is_active')->default(true);
                $table->timestamp('next_run_at')->nullable();
                $table->timestamp('last_run_at')->nullable();
                $table->timestamps();
                $table->index(['is_active', 'next_run_at']);
            });
        }
    }

    public function down(): void
    {
        // Corrective migration: never drop compliance report history.
    }
};

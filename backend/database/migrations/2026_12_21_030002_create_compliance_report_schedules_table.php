<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * PRD 212: scheduled compliance report generation. The hourly
 * `compliance:run-scheduled-reports` command creates a generation
 * for each due active schedule and advances next_run_at.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('compliance_report_schedules')) {
            return;
        }

        Schema::create('compliance_report_schedules', function (Blueprint $table) {
            $table->id();
            $table->string('report_code', 64);
            $table->string('frequency', 16); // daily|weekly|monthly
            $table->json('filters')->nullable();
            $table->uuid('requested_by')->nullable();
            $table->boolean('is_active')->default(true);
            $table->timestamp('next_run_at')->nullable();
            $table->timestamp('last_run_at')->nullable();
            $table->timestamps();
            $table->index(['is_active', 'next_run_at']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('compliance_report_schedules');
    }
};

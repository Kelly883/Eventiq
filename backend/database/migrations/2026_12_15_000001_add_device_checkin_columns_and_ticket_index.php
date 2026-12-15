<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (!Schema::hasTable('tickets')) {
            return;
        }

        Schema::table('tickets', function (Blueprint $table) {
            if (!Schema::hasColumn('tickets', 'device_checked_in_at')) {
                $table->dateTime('device_checked_in_at')->nullable()->after('checked_in_at');
            }
            if (!Schema::hasColumn('tickets', 'device_scan_id')) {
                $table->string('device_scan_id', 64)->nullable()->after('device_checked_in_at');
                $table->index('device_scan_id', 'tickets_device_scan_id_index');
            }
            if (!Schema::hasIndex('tickets', 'tickets_event_status_checked_in_index')) {
                $table->index(['event_id', 'status', 'checked_in_at'], 'tickets_event_status_checked_in_index');
            }
        });
    }

    public function down(): void
    {
        if (!Schema::hasTable('tickets')) {
            return;
        }

        Schema::table('tickets', function (Blueprint $table) {
            try {
                $table->dropIndex('tickets_event_status_checked_in_index');
            } catch (\Throwable $e) {
            }
            if (Schema::hasColumn('tickets', 'device_scan_id')) {
                $table->dropColumn('device_scan_id');
            }
            if (Schema::hasColumn('tickets', 'device_checked_in_at')) {
                $table->dropColumn('device_checked_in_at');
            }
        });
    }
};

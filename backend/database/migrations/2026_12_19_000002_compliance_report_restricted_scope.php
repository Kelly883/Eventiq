<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Record whether an access_audit generation was scoped to include
 * confidential/restricted rows. Default true: generations created
 * before this column existed were unscoped, so they must fail
 * closed on download for plain admins.
 * Autocommit + guarded (Neon pooler / resumable partial apply).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('compliance_report_generations')
            && ! Schema::hasColumn('compliance_report_generations', 'includes_restricted')) {
            Schema::table('compliance_report_generations', function (Blueprint $table) {
                $table->boolean('includes_restricted')->default(true);
            });
        }
    }

    public function down(): void
    {
        // Keep the column: dropping it would re-open legacy
        // unscoped access-audit downloads to plain admins.
    }
};

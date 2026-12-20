<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * PRD steps 69-75 schema integrity.
 * Step 69 requires one dashboard-preference row per user, but only a
 * plain index existed on user_id, so concurrent first-saves could
 * create duplicates and reads became nondeterministic. Dedupe keeping
 * the most recently updated row, then add the unique index.
 * Autocommit + guarded so a rerun after partial apply resumes.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('user_dashboard_preferences') || ! Schema::hasColumn('user_dashboard_preferences', 'user_id')) {
            return;
        }

        $duplicateUsers = DB::table('user_dashboard_preferences')
            ->select('user_id')
            ->groupBy('user_id')
            ->havingRaw('COUNT(*) > 1')
            ->pluck('user_id');

        foreach ($duplicateUsers as $userId) {
            $keepId = DB::table('user_dashboard_preferences')
                ->where('user_id', $userId)
                ->orderByDesc('updated_at')
                ->orderByDesc('created_at')
                ->value('id');
            DB::table('user_dashboard_preferences')
                ->where('user_id', $userId)
                ->where('id', '!=', $keepId)
                ->delete();
        }

        if (in_array(DB::getDriverName(), ['pgsql', 'sqlite'], true)) {
            DB::statement('CREATE UNIQUE INDEX IF NOT EXISTS user_dashboard_preferences_user_id_unique ON user_dashboard_preferences (user_id)');
        }
    }

    public function down(): void
    {
        if (in_array(DB::getDriverName(), ['pgsql', 'sqlite'], true)) {
            DB::statement('DROP INDEX IF EXISTS user_dashboard_preferences_user_id_unique');
        }
    }
};

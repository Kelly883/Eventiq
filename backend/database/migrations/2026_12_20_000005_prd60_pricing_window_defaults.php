<?php
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * PRD step 60 verification: pricing_windows defaults must be
 * is_active=false, priority=0 so a window created without explicit
 * flags is not immediately live. Corrective migration (the create
 * migration already ran in production); guarded + autocommit per
 * the Neon pooler convention. Existing rows are untouched.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('pricing_windows')
            || ! Schema::hasColumn('pricing_windows', 'is_active')
            || ! Schema::hasColumn('pricing_windows', 'priority')) {
            return;
        }
        if (DB::getDriverName() === 'pgsql') {
            DB::statement('ALTER TABLE pricing_windows ALTER COLUMN is_active SET DEFAULT false');
            DB::statement('ALTER TABLE pricing_windows ALTER COLUMN priority SET DEFAULT 0');
        } else {
            // SQLite table rebuild (change()) fails while views
            // reference pricing_windows; drop + recreate them.
            $views = DB::select("SELECT name, sql FROM sqlite_master WHERE type='view' AND sql LIKE '%pricing_windows%'");
            foreach ($views as $view) {
                DB::statement('DROP VIEW IF EXISTS "' . $view->name . '"');
            }
            Schema::table('pricing_windows', function (Blueprint $table) {
                $table->boolean('is_active')->default(false)->change();
                $table->integer('priority')->default(0)->change();
            });
            foreach ($views as $view) {
                DB::statement($view->sql);
            }
        }
    }

    public function down(): void
    {
        // Restoring live-by-default windows would reintroduce the
        // step-60 defect. No-op.
    }
};

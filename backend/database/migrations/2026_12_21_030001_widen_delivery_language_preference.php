<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * PRD 203/214: delivery language preference was an enum limited to
 * en/es/fr/de; the UI now offers the bundled languages incl. Hebrew.
 * Widen to a plain string so new locales never need a schema change.
 * Guarded + resumable, following the delivery_preferences schema
 * migrations' pattern.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('delivery_preferences')
            || ! Schema::hasColumn('delivery_preferences', 'language_preference')) {
            return;
        }

        Schema::table('delivery_preferences', function (Blueprint $table) {
            $table->string('language_preference', 10)->default('en')->change();
        });

        // Postgres stores Laravel enums as varchar + CHECK constraint;
        // change() alone leaves the old check in place (verified on
        // PG16: 'he' violated delivery_preferences_language_preference_check).
        if (DB::connection()->getDriverName() === 'pgsql') {
            DB::statement('ALTER TABLE delivery_preferences DROP CONSTRAINT IF EXISTS delivery_preferences_language_preference_check');
        }
    }

    public function down(): void
    {
        // Intentionally not narrowed back: values outside the old
        // enum (e.g. 'he') would violate it.
    }
};

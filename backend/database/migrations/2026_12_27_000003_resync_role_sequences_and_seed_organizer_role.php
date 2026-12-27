<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Production become-organizer 500 (2026-12-27): POST
 * /api/organizers/become failed with SQLSTATE[25P02] at the roles
 * lookup inside its transaction. Root class: the organizer role
 * row was absent and creating it collided on a unique constraint
 * (roles id sequence lagging behind max(id) after explicit-id
 * seeding), aborting the Postgres transaction.
 *
 * Corrective, guarded/resumable (withinTransaction=false, Neon
 * pooler convention): resync the id sequences of the bigint-PK
 * tables on the onboarding path to max(id), then seed the
 * organizer system role if missing. No-op on non-Postgres.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            return;
        }

        foreach (['roles', 'organizers', 'permissions'] as $table) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, 'id')) {
                continue;
            }
            DB::statement(
                "SELECT setval(pg_get_serial_sequence('{$table}', 'id'), "
                ."COALESCE((SELECT MAX(id) FROM {$table}), 0) + 1, false) "
                ."WHERE pg_get_serial_sequence('{$table}', 'id') IS NOT NULL"
            );
        }

        if (Schema::hasTable('roles')) {
            $row = ['name' => 'organizer'];
            foreach (['description' => 'Organizer', 'isSystemRole' => true] as $col => $value) {
                if (Schema::hasColumn('roles', $col)) {
                    $row[$col] = $value;
                }
            }
            foreach (['created_at', 'updated_at'] as $col) {
                if (Schema::hasColumn('roles', $col)) {
                    $row[$col] = now();
                }
            }
            DB::table('roles')->insertOrIgnore($row);
        }
    }

    public function down(): void
    {
        // Sequence resync + seeded system role are additive live
        // state; keep them.
    }
};

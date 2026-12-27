<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Production become-organizer still 500ing 2026-12-27 after the
 * role-sequence fix: SQLSTATE[25P02] at the hasRoleRaw() check
 * inside the onboarding transaction. Production schema has
 * repeatedly diverged from migrations (missing organizer role,
 * lagging sequences, missing compliance tables), so self-heal
 * every table/column the onboarding path touches, guarded and
 * resumable (withinTransaction=false, Neon pooler convention).
 * Additive only: never drops or rewrites existing rows.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('users') && ! Schema::hasColumn('users', 'role_id')) {
            Schema::table('users', function (Blueprint $table) {
                $table->unsignedBigInteger('role_id')->nullable();
            });
        }

        if (! Schema::hasTable('role_user')
            && Schema::hasTable('roles') && Schema::hasTable('users')) {
            Schema::create('role_user', function (Blueprint $table) {
                $table->unsignedBigInteger('role_id');
                $table->uuid('user_id');
                $table->primary(['role_id', 'user_id']);
                $table->foreign('role_id')->references('id')->on('roles')->cascadeOnDelete();
                $table->foreign('user_id')->references('id')->on('users')->cascadeOnDelete();
            });
        }

        if (Schema::hasTable('organizers')) {
            foreach (['user_id', 'userId'] as $col) {
                if (! Schema::hasColumn('organizers', $col)) {
                    Schema::table('organizers', function (Blueprint $table) use ($col) {
                        $table->uuid($col)->nullable();
                    });
                }
            }
            if (! Schema::hasColumn('organizers', 'deletedAt')) {
                Schema::table('organizers', function (Blueprint $table) {
                    $table->timestamp('deletedAt')->nullable();
                });
            }
            // Backfill whichever owner column is missing from the
            // other so the onboarding lookup finds existing rows.
            if (Schema::hasColumn('organizers', 'user_id')
                && Schema::hasColumn('organizers', 'userId')) {
                DB::table('organizers')->whereNull('user_id')->whereNotNull('userId')
                    ->update(['user_id' => DB::raw('"userId"')]);
                DB::table('organizers')->whereNull('userId')->whereNotNull('user_id')
                    ->update(['userId' => DB::raw('user_id')]);
            }
        }

        if (DB::connection()->getDriverName() === 'pgsql') {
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
        // Additive self-heal of live schema; keep it.
    }
};

<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Email identity is case-insensitive, but the users.email unique
 * index is case-sensitive on Postgres, so Ada@x and ada@x could
 * coexist. Auth now normalizes to lowercase and looks up with
 * LOWER(email). This migration:
 *  1. lowercases stored emails that have no case-duplicate, and
 *  2. adds a functional unique index on LOWER(email) when (and
 *     only when) no case-duplicates remain — existing duplicates
 *     need a manual account merge, and must not crash deploys.
 * Autocommit + guarded so a rerun after partial apply resumes.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('users') || ! Schema::hasColumn('users', 'email')) {
            return;
        }

        $duplicateLowers = DB::table('users')
            ->selectRaw('LOWER(email) AS lower_email')
            ->groupByRaw('LOWER(email)')
            ->havingRaw('COUNT(*) > 1')
            ->pluck('lower_email')
            ->all();

        // Normalize singleton groups only; touching one side of a
        // case-duplicate pair would violate the plain unique index.
        $query = DB::table('users')->whereRaw('email <> LOWER(email)');
        if ($duplicateLowers !== []) {
            $query->whereNotIn(DB::raw('LOWER(email)'), $duplicateLowers);
        }
        // SQLite/PG both support UPDATE ... SET email = LOWER(email)
        // via query builder raw value.
        $query->update(['email' => DB::raw('LOWER(email)')]);

        if ($duplicateLowers !== []) {
            return; // manual merge required before index can exist
        }

        $driver = DB::getDriverName();
        if ($driver === 'pgsql') {
            DB::statement('CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users (LOWER(email))');
        } elseif ($driver === 'sqlite') {
            DB::statement('CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_unique ON users (LOWER(email))');
        }
    }

    public function down(): void
    {
        // Keep normalized emails; only drop the functional index.
        if (in_array(DB::getDriverName(), ['pgsql', 'sqlite'], true)) {
            DB::statement('DROP INDEX IF EXISTS users_email_lower_unique');
        }
    }
};

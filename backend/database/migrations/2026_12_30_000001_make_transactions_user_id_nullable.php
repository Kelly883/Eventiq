<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Guest payments have no user: orders.user_id and payments.user_id
 * are both nullable, but transactions.user_id was created NOT NULL.
 * The unified webhook now writes the Transaction ledger on every
 * verified status, so a guest (or user-less payment) insert violated
 * the constraint, poisoned the surrounding transaction on Postgres
 * (25P02 on the next statement) and the webhook 502'd forever on
 * redelivery. The ledger must record guest money too.
 *
 * Neon pooler lesson (25P02): NO transaction. Guarded so a rerun
 * after a partial apply resumes; already-nullable is a no-op.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('transactions') || ! Schema::hasColumn('transactions', 'user_id')) {
            return;
        }
        if ($this->isNullable()) {
            return;
        }
        if (DB::connection()->getDriverName() === 'pgsql') {
            DB::statement('ALTER TABLE transactions ALTER COLUMN user_id DROP NOT NULL');
        } else {
            Schema::table('transactions', function (Blueprint $t) {
                $t->uuid('user_id')->nullable()->change();
            });
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable('transactions') || ! Schema::hasColumn('transactions', 'user_id')) {
            return;
        }
        // Guest ledger rows may exist by now; re-adding NOT NULL
        // would fail (or worse, tempt deleting money rows). Only
        // restore the constraint when no nulls are present.
        if (DB::table('transactions')->whereNull('user_id')->exists()) {
            return;
        }
        if (DB::connection()->getDriverName() === 'pgsql') {
            DB::statement('ALTER TABLE transactions ALTER COLUMN user_id SET NOT NULL');
        } else {
            Schema::table('transactions', function (Blueprint $t) {
                $t->uuid('user_id')->nullable(false)->change();
            });
        }
    }

    private function isNullable(): bool
    {
        $driver = DB::connection()->getDriverName();
        if ($driver === 'pgsql') {
            $row = DB::selectOne(
                "SELECT is_nullable FROM information_schema.columns
                 WHERE table_name = 'transactions' AND column_name = 'user_id'"
            );

            return ($row->is_nullable ?? 'NO') === 'YES';
        }
        if ($driver === 'sqlite') {
            foreach (DB::select("PRAGMA table_info('transactions')") as $col) {
                if ($col->name === 'user_id') {
                    return (int) $col->notnull === 0;
                }
            }
        }

        return false;
    }
};

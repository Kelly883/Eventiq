<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Replace the Postgres DELETE rule on fraud_events with a trigger.
 *
 * 2026_08_07_000007 created `CREATE RULE ... ON DELETE DO INSTEAD
 * NOTHING` on Postgres. A rewrite rule on a table that is the target
 * of foreign keys breaks referential-integrity queries: deleting ANY
 * user (or order) fails with "referential integrity query ... gave
 * unexpected result / rule having rewritten the query", even when the
 * user has no fraud_events rows. Verified on Postgres 16.
 *
 * A BEFORE DELETE trigger raising an exception preserves the
 * immutability intent (fraud rows cannot be hard-deleted, including
 * via FK cascade — so a user/order WITH fraud rows cannot be deleted
 * until the rows are archived/handled) without breaking RI checks
 * for users/orders without fraud rows. SQLite/MySQL already use
 * triggers and are untouched.
 */
return new class extends Migration
{
    // Same managed-Postgres transaction-abort exposure as favorites
    // (2026-12-17 prod failure): opt out of the transaction wrapper;
    // every statement below is idempotent.
    public $withinTransaction = false;

    public function up(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql' || ! $this->tableExists('fraud_events')) {
            return;
        }

        DB::statement('DROP RULE IF EXISTS prevent_fraud_events_delete ON fraud_events');
        DB::statement(<<<'SQL'
            CREATE OR REPLACE FUNCTION prevent_fraud_events_delete_fn()
            RETURNS trigger AS $$
            BEGIN
                RAISE EXCEPTION 'DELETE operations are not allowed on fraud_events. Use is_archived flag instead.';
            END;
            $$ LANGUAGE plpgsql
        SQL);
        DB::statement('DROP TRIGGER IF EXISTS prevent_fraud_events_delete ON fraud_events');
        DB::statement(<<<'SQL'
            CREATE TRIGGER prevent_fraud_events_delete
            BEFORE DELETE ON fraud_events
            FOR EACH ROW EXECUTE FUNCTION prevent_fraud_events_delete_fn()
        SQL);
    }

    public function down(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql' || ! $this->tableExists('fraud_events')) {
            return;
        }

        DB::statement('DROP TRIGGER IF EXISTS prevent_fraud_events_delete ON fraud_events');
        DB::statement('DROP FUNCTION IF EXISTS prevent_fraud_events_delete_fn()');
        // Restore the previous (broken-RI) rule for exact reversibility.
        DB::statement('DROP RULE IF EXISTS prevent_fraud_events_delete ON fraud_events');
        DB::statement('CREATE RULE prevent_fraud_events_delete AS ON DELETE TO fraud_events DO INSTEAD NOTHING');
    }

    private function tableExists(string $table): bool
    {
        try {
            return Schema::hasTable($table);
        } catch (\Throwable) {
            try {
                return DB::selectOne(
                    'SELECT 1 AS x FROM pg_catalog.pg_tables WHERE schemaname = current_schema() AND tablename = ?',
                    [$table]
                ) !== null;
            } catch (\Throwable) {
                return false;
            }
        }
    }
};

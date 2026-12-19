<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Converge Postgres schema drift that SQLite type affinity hid
 * (31 PG-only test failures, reproduced on PG16):
 *
 *  1. payments.payment_intent_id stayed NOT NULL on Postgres (it is
 *     the renamed gateway_reference) while every later migration and
 *     the SQLite rebuilds treat it as nullable. A payment created
 *     with only gateway_reference failed 23502 on PG.
 *  2. UUID primary keys converted from BIGINT (tickets, payments,
 *     order_items, ...) have no database default, so any insert that
 *     does not go through an Eloquent creating-hook (query builder,
 *     raw SQL, another service) fails 23502 on PG while SQLite
 *     happily assigns a rowid. Give every uuid PK a
 *     gen_random_uuid() default.
 *  3. Encrypted-cast columns stored in varchar(255):
 *     delivery_events.recipient, delivery_preferences.email_address
 *     and .phone_number. Laravel's encrypted cast expands a short
 *     email past 255 chars, so inserts overflow (22001) on PG;
 *     SQLite ignores varchar length. Widen to text.
 *  4. tickets.attendee_name / attendee_email / tier stayed NOT NULL
 *     on Postgres (first added without nullable, later migrations
 *     only add them nullable when absent). Ticket purge nulls the
 *     attendee fields for GDPR, so purge itself would fail 23502
 *     on PG. Drop NOT NULL to match the intended schema.
 *  5. ticket_tiers active-name uniqueness: Postgres has a partial
 *     unique index (WHERE deleted_at IS NULL); SQLite got a plain
 *     (event_id, name, deleted_at) unique, and NULLs are distinct
 *     there, so duplicate active names were allowed on SQLite only.
 *     Give SQLite the same partial index.
 *
 * Autocommit + guarded by current catalog state (Neon pooler lesson:
 * a failed statement inside a transaction aborts it with 25P02), so
 * a rerun after a partial apply resumes and a second run is a no-op.
 * Nothing is caught and swallowed.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (DB::getDriverName() === 'pgsql') {
            $this->convergePostgres();
        } elseif (DB::getDriverName() === 'sqlite') {
            $this->convergeSqlite();
        }
    }

    public function down(): void
    {
        // Irreversible by design: re-imposing NOT NULL / varchar(255)
        // would break rows written under the converged schema, and
        // dropping PK defaults only reintroduces the drift.
    }

    private function convergePostgres(): void
    {
        // 1. payments.payment_intent_id nullable.
        if (Schema::hasTable('payments') && Schema::hasColumn('payments', 'payment_intent_id')
            && ! $this->isNullable('payments', 'payment_intent_id')) {
            DB::statement('ALTER TABLE payments ALTER COLUMN payment_intent_id DROP NOT NULL');
        }

        foreach (['attendee_name', 'attendee_email', 'tier'] as $column) {
            if (Schema::hasTable('tickets') && Schema::hasColumn('tickets', $column)
                && ! $this->isNullable('tickets', $column)) {
                DB::statement("ALTER TABLE tickets ALTER COLUMN {$column} DROP NOT NULL");
            }
        }

        // 2. gen_random_uuid() default on every uuid primary key
        //    that lacks a default.
        $uuidPrimaryKeys = DB::select(
            "SELECT c.table_name
             FROM information_schema.columns c
             JOIN information_schema.table_constraints tc
               ON tc.table_schema = c.table_schema
              AND tc.table_name = c.table_name
              AND tc.constraint_type = 'PRIMARY KEY'
             JOIN information_schema.key_column_usage kcu
               ON kcu.constraint_schema = tc.constraint_schema
              AND kcu.constraint_name = tc.constraint_name
              AND kcu.table_name = c.table_name
              AND kcu.column_name = c.column_name
             WHERE c.table_schema = current_schema()
               AND c.column_name = 'id'
               AND c.data_type = 'uuid'
               AND c.column_default IS NULL"
        );
        foreach ($uuidPrimaryKeys as $row) {
            $table = str_replace('"', '""', $row->table_name);
            DB::statement("ALTER TABLE \"{$table}\" ALTER COLUMN id SET DEFAULT gen_random_uuid()");
        }

        // 3. Encrypted-cast columns to text.
        foreach ([
            ['delivery_events', 'recipient'],
            ['delivery_preferences', 'email_address'],
            ['delivery_preferences', 'phone_number'],
        ] as [$table, $column]) {
            if (Schema::hasTable($table) && Schema::hasColumn($table, $column)
                && $this->columnType($table, $column) === 'character varying') {
                DB::statement("ALTER TABLE {$table} ALTER COLUMN {$column} TYPE text");
            }
        }
    }

    private function convergeSqlite(): void
    {
        if (! Schema::hasTable('ticket_tiers')) {
            return;
        }

        $index = DB::selectOne(
            "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'ticket_tiers_event_name_deleted_at_unique'"
        );
        if ($index && str_contains(strtolower((string) $index->sql), 'where')) {
            return; // already the partial index
        }
        if ($index) {
            DB::statement('DROP INDEX ticket_tiers_event_name_deleted_at_unique');
        }
        DB::statement(
            'CREATE UNIQUE INDEX ticket_tiers_event_name_deleted_at_unique
             ON ticket_tiers (event_id, name) WHERE deleted_at IS NULL'
        );
    }

    private function isNullable(string $table, string $column): bool
    {
        $row = DB::selectOne(
            'SELECT is_nullable FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?',
            [$table, $column]
        );

        return ($row->is_nullable ?? 'YES') === 'YES';
    }

    private function columnType(string $table, string $column): ?string
    {
        $row = DB::selectOne(
            'SELECT data_type FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?',
            [$table, $column]
        );

        return $row->data_type ?? null;
    }
};

<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Corrective migration: on PostgreSQL the payments / order_items /
 * tickets primary keys ended up BIGINT (early create migrations), while
 * the models generate UUID keys and every other checkout table (users,
 * orders) is UUID. Inserting an order item, payment or ticket on
 * Postgres therefore fails with 22P02 invalid input syntax for bigint —
 * checkout cannot complete on a fresh/prod-like PG schema. SQLite hid
 * this (type affinity accepts UUID text in an integer column).
 *
 * Converts each BIGINT id to UUID, preserving rows: a new UUID is
 * generated per row and every referencing FK column is remapped through
 * the old id before the old columns are dropped. Tables already UUID
 * (e.g. an environment where the ensure-migrations created them) are
 * skipped, so this is a no-op there.
 *
 * Neon pooler lesson (25P02): NO transaction. Every statement runs in
 * autocommit, catalog introspection is safe there, failures surface as
 * the root error, and each step is guarded by current column type /
 * existence so a rerun after a partial apply resumes. Nothing is
 * caught and swallowed. Postgres only; SQLite already stores UUIDs.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    /** Referencing columns to remap per converted table. */
    private const REFERENCES = [
        'payments' => [
            ['refund_requests', 'payment_id'],
        ],
        'order_items' => [],
        'tickets' => [
            ['audit_logs', 'ticket_id'],
            ['check_ins', 'ticket_id'],
            ['delivery_events', 'ticket_id'],
            ['fraud_events', 'ticket_id'],
            ['refund_requests', 'ticket_id'],
            ['transactions', 'ticket_id'],
        ],
    ];

    public function up(): void
    {
        if (DB::getDriverName() !== 'pgsql') {
            return;
        }

        foreach (self::REFERENCES as $table => $references) {
            $this->convertTable($table, $references);
        }

        // payments.event_id / organizer_id drifted to UUID while events
        // and organizers have BIGINT ids: inserting a payment with an
        // event id fails on Postgres (22P02). Convert back to BIGINT;
        // non-numeric legacy UUID values cannot reference a bigint row
        // and are nulled.
        foreach ([['payments', 'event_id', 'events'], ['payments', 'organizer_id', 'organizers']] as [$table, $column, $ref]) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, $column)
                || $this->columnType($table, $column) !== 'uuid') {
                continue;
            }
            $fk = $this->foreignKey($table, $column, $ref);
            if ($fk) {
                DB::statement("ALTER TABLE {$table} DROP CONSTRAINT {$fk['name']}");
            }
            DB::statement(
                "ALTER TABLE {$table} ALTER COLUMN {$column} TYPE bigint
                 USING (CASE WHEN {$column}::text ~ '^[0-9]+$'
                             THEN {$column}::text::bigint ELSE NULL END)"
            );
            if (Schema::hasTable($ref)) {
                DB::statement(
                    "ALTER TABLE {$table} ADD CONSTRAINT {$table}_{$column}_foreign
                     FOREIGN KEY ({$column}) REFERENCES {$ref} (id) ON DELETE SET NULL"
                );
            }
        }
    }

    public function down(): void
    {
        // Irreversible by design: generated UUIDs cannot map back to the
        // original bigint ids once referencing columns are remapped.
    }

    private function convertTable(string $table, array $references): void
    {
        if (! Schema::hasTable($table) || $this->columnType($table, 'id') === 'uuid') {
            return;
        }

        // 1. New UUID identity per row.
        if (! Schema::hasColumn($table, 'id_uuid')) {
            DB::statement("ALTER TABLE {$table} ADD COLUMN id_uuid uuid");
        }
        DB::statement("UPDATE {$table} SET id_uuid = gen_random_uuid() WHERE id_uuid IS NULL");
        DB::statement("ALTER TABLE {$table} ALTER COLUMN id_uuid SET NOT NULL");
        DB::statement("CREATE UNIQUE INDEX IF NOT EXISTS {$table}_id_uuid_unique ON {$table} (id_uuid)");

        // 2. Remap referencing columns through the old bigint id.
        foreach ($references as [$refTable, $refColumn]) {
            $this->convertReference($table, $refTable, $refColumn);
        }

        // 3. Swap the primary key.
        $pk = $this->primaryKeyConstraint($table);
        if ($pk) {
            DB::statement("ALTER TABLE {$table} DROP CONSTRAINT {$pk}");
        }
        DB::statement("ALTER TABLE {$table} DROP COLUMN id");
        DB::statement("ALTER TABLE {$table} RENAME COLUMN id_uuid TO id");
        DB::statement("ALTER TABLE {$table} ADD PRIMARY KEY (id)");
        // The id_uuid unique index stays: remapped FKs depend on it.
        // It is redundant with the PK but harmless.
    }

    private function convertReference(string $table, string $refTable, string $refColumn): void
    {
        if (! Schema::hasTable($refTable)
            || ! Schema::hasColumn($refTable, $refColumn)
            || $this->columnType($refTable, $refColumn) === 'uuid') {
            return;
        }

        $nullable = $this->isNullable($refTable, $refColumn);
        $fk = $this->foreignKey($refTable, $refColumn, $table);
        $onDelete = $fk['on_delete'] ?? 'NO ACTION';

        if ($fk) {
            DB::statement("ALTER TABLE {$refTable} DROP CONSTRAINT {$fk['name']}");
        }

        $uuidColumn = $refColumn . '_uuid';
        if (! Schema::hasColumn($refTable, $uuidColumn)) {
            DB::statement("ALTER TABLE {$refTable} ADD COLUMN {$uuidColumn} uuid");
        }
        DB::statement(
            "UPDATE {$refTable} r SET {$uuidColumn} = t.id_uuid
             FROM {$table} t WHERE r.{$refColumn} = t.id AND r.{$uuidColumn} IS NULL"
        );
        // Orphan references (pointing at rows that no longer exist) cannot
        // be remapped; null them where allowed rather than failing the
        // whole conversion on a dangling legacy value.
        if ($nullable) {
            DB::statement(
                "UPDATE {$refTable} SET {$refColumn} = NULL
                 WHERE {$refColumn} IS NOT NULL AND {$uuidColumn} IS NULL"
            );
        }

        DB::statement("ALTER TABLE {$refTable} DROP COLUMN {$refColumn}");
        DB::statement("ALTER TABLE {$refTable} RENAME COLUMN {$uuidColumn} TO {$refColumn}");
        if (! $nullable) {
            DB::statement("ALTER TABLE {$refTable} ALTER COLUMN {$refColumn} SET NOT NULL");
        }
        DB::statement(
            "ALTER TABLE {$refTable} ADD CONSTRAINT {$refTable}_{$refColumn}_foreign
             FOREIGN KEY ({$refColumn}) REFERENCES {$table} (id_uuid) ON DELETE {$onDelete}"
        );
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

    private function isNullable(string $table, string $column): bool
    {
        $row = DB::selectOne(
            'SELECT is_nullable FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?',
            [$table, $column]
        );

        return ($row->is_nullable ?? 'YES') === 'YES';
    }

    private function primaryKeyConstraint(string $table): ?string
    {
        $row = DB::selectOne(
            "SELECT conname FROM pg_constraint
             WHERE contype = 'p' AND conrelid = ?::regclass",
            [$table]
        );

        return $row->conname ?? null;
    }

    /** @return ?array{name: string, on_delete: string} */
    private function foreignKey(string $refTable, string $refColumn, string $table): ?array
    {
        $row = DB::selectOne(
            "SELECT c.conname AS name,
                    CASE c.confdeltype
                        WHEN 'c' THEN 'CASCADE'
                        WHEN 'n' THEN 'SET NULL'
                        WHEN 'd' THEN 'SET DEFAULT'
                        WHEN 'r' THEN 'RESTRICT'
                        ELSE 'NO ACTION'
                    END AS on_delete
             FROM pg_constraint c
             JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
             WHERE c.contype = 'f'
               AND c.conrelid = ?::regclass
               AND c.confrelid = ?::regclass
               AND a.attname = ?",
            [$refTable, $table, $refColumn]
        );

        return $row ? ['name' => $row->name, 'on_delete' => $row->on_delete] : null;
    }
};

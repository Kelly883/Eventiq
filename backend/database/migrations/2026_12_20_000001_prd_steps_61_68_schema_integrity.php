<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * PRD steps 61-68 verification fix.
 *
 * Fresh-build audit found: tickets lost all foreign keys in a later table
 * rebuild, inventory_adjustments.organizer_id had no FK, and
 * delivery_events lacked fraud_event_id / delivery_blocked / block_reason /
 * error_code (the DeliveryEvent model already mass-assigns fraud_event_id).
 *
 * Guarded + resumable: each FK is added only when absent AND no orphan rows
 * exist; orphans skip that FK with a warning instead of crashing deploy
 * (operator cleans orphans, reruns migration). Autocommit on Postgres so a
 * single failure cannot poison the batch (SQLSTATE 25P02).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    /** table => [column => [refTable, onDelete]] */
    private array $foreignKeys = [
        'tickets' => [
            'order_id' => ['orders', 'RESTRICT'],
            'user_id' => ['users', 'SET NULL'],
            'event_id' => ['events', 'RESTRICT'],
            'ticket_tier_id' => ['ticket_tiers', 'RESTRICT'],
            'checked_in_by' => ['users', 'SET NULL'],
        ],
        'inventory_adjustments' => [
            'organizer_id' => ['users', 'SET NULL'],
        ],
    ];

    public function up(): void
    {
        $this->addDeliveryColumns();

        foreach ($this->foreignKeys as $table => $fks) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            $driver = DB::getDriverName();
            if ($driver === 'sqlite') {
                $this->addForeignKeysSqlite($table, $fks);
            } elseif ($driver === 'pgsql') {
                $this->addForeignKeysPgsql($table, $fks);
            }
            // Other drivers: schema already FK-managed elsewhere; no-op.
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('delivery_events')) {
            $cols = array_values(array_filter(
                ['fraud_event_id', 'delivery_blocked', 'block_reason', 'error_code'],
                fn ($c) => Schema::hasColumn('delivery_events', $c)
            ));
            if ($cols) {
                Schema::table('delivery_events', function (Blueprint $table) use ($cols) {
                    if (in_array('fraud_event_id', $cols, true) && DB::getDriverName() !== 'sqlite') {
                        $table->dropForeign(['fraud_event_id']);
                    }
                    $table->dropColumn($cols);
                });
            }
        }
        // FK removal on tickets/inventory_adjustments is intentionally not
        // reversed: dropping integrity constraints on rollback is unsafe.
    }

    private function addDeliveryColumns(): void
    {
        if (! Schema::hasTable('delivery_events')) {
            return;
        }
        Schema::table('delivery_events', function (Blueprint $table) {
            if (! Schema::hasColumn('delivery_events', 'fraud_event_id')) {
                $table->uuid('fraud_event_id')->nullable();
            }
            if (! Schema::hasColumn('delivery_events', 'delivery_blocked')) {
                $table->boolean('delivery_blocked')->default(false);
            }
            if (! Schema::hasColumn('delivery_events', 'block_reason')) {
                $table->string('block_reason')->nullable();
            }
            if (! Schema::hasColumn('delivery_events', 'error_code')) {
                $table->string('error_code')->nullable();
            }
        });
        if (Schema::hasTable('fraud_events') && DB::getDriverName() === 'pgsql') {
            $exists = DB::selectOne(
                "select 1 from pg_constraint where conname = 'delivery_events_fraud_event_id_foreign'"
            );
            if (! $exists) {
                DB::statement(
                    'ALTER TABLE delivery_events ADD CONSTRAINT delivery_events_fraud_event_id_foreign '
                    .'FOREIGN KEY (fraud_event_id) REFERENCES fraud_events(id) ON DELETE SET NULL'
                );
            }
        }
        // SQLite: column + index only (FK requires rebuild; fraud link is
        // nullable audit metadata, enforced at app layer in tests).
        try {
            Schema::table('delivery_events', fn (Blueprint $t) => $t->index('fraud_event_id'));
        } catch (\Throwable) {
            // index already exists
        }
    }

    private function orphansExist(string $table, string $column, string $refTable): bool
    {
        return DB::table($table)
            ->whereNotNull($column)
            ->whereNotExists(fn ($q) => $q->select(DB::raw(1))
                ->from($refTable)
                ->whereColumn("{$refTable}.id", "{$table}.{$column}"))
            ->exists();
    }

    private function addForeignKeysPgsql(string $table, array $fks): void
    {
        foreach ($fks as $column => [$refTable, $onDelete]) {
            if (! Schema::hasColumn($table, $column) || ! Schema::hasTable($refTable)) {
                continue;
            }
            $constraint = "{$table}_{$column}_foreign";
            $exists = DB::selectOne(
                'select 1 from pg_constraint where conname = ?',
                [$constraint]
            );
            if ($exists) {
                continue;
            }
            if ($this->orphansExist($table, $column, $refTable)) {
                Log::warning("PRD61-68: skipping FK {$constraint}; orphan rows exist. Clean orphans and rerun migration.");
                continue;
            }
            DB::statement(
                "ALTER TABLE \"{$table}\" ADD CONSTRAINT \"{$constraint}\" "
                ."FOREIGN KEY (\"{$column}\") REFERENCES \"{$refTable}\"(id) ON DELETE {$onDelete}"
            );
        }
    }

    private function addForeignKeysSqlite(string $table, array $fks): void
    {
        $existing = collect(DB::select("PRAGMA foreign_key_list({$table})"))
            ->pluck('from')->all();
        $missing = array_filter(
            $fks,
            fn ($column) => ! in_array($column, $existing, true)
                && Schema::hasColumn($table, $column),
            ARRAY_FILTER_USE_KEY
        );
        if (! $missing) {
            return;
        }
        foreach ($missing as $column => [$refTable]) {
            if (Schema::hasTable($refTable) && $this->orphansExist($table, $column, $refTable)) {
                Log::warning("PRD61-68: skipping FK {$table}.{$column}; orphan rows exist.");
                unset($missing[$column]);
            }
        }
        if (! $missing) {
            return;
        }

        $columns = DB::select("PRAGMA table_info({$table})");
        $indexes = DB::select(
            "select sql from sqlite_master where type='index' and tbl_name=? and sql is not null",
            [$table]
        );
        $triggers = DB::select(
            "select sql from sqlite_master where type='trigger' and tbl_name=? and sql is not null",
            [$table]
        );
        $existingFks = DB::select("PRAGMA foreign_key_list({$table})");

        $defs = [];
        $names = [];
        foreach ($columns as $col) {
            $names[] = $col->name;
            $def = '"' . $col->name . '" ' . ($col->type ?: 'varchar');
            if ($col->notnull) {
                $def .= ' not null';
            }
            if ($col->dflt_value !== null) {
                $def .= ' default ' . $col->dflt_value;
            }
            $defs[] = $def;
        }
        $defs[] = 'primary key ("id")';
        foreach ($existingFks as $fk) {
            $defs[] = "foreign key (\"{$fk->from}\") references \"{$fk->table}\"(\"{$fk->to}\") on delete {$fk->on_delete}";
        }
        foreach ($missing as $column => [$refTable, $onDelete]) {
            $defs[] = "foreign key (\"{$column}\") references \"{$refTable}\"(\"id\") on delete {$onDelete}";
        }

        DB::statement('PRAGMA foreign_keys = OFF');
        // Triggers/views on other tables reference this table by name;
        // legacy rename semantics keep those references pointing at the
        // rebuilt table instead of rewriting/erroring on them.
        DB::statement('PRAGMA legacy_alter_table = ON');
        try {
            DB::transaction(function () use ($table, $defs, $names) {
                DB::statement("CREATE TABLE \"{$table}_prd6168\" (" . implode(', ', $defs) . ')');
                $list = '"' . implode('", "', $names) . '"';
                DB::statement("INSERT INTO \"{$table}_prd6168\" ({$list}) SELECT {$list} FROM \"{$table}\"");
                DB::statement("DROP TABLE \"{$table}\"");
                DB::statement("ALTER TABLE \"{$table}_prd6168\" RENAME TO \"{$table}\"");
            });
            foreach (array_merge($indexes, $triggers) as $row) {
                DB::statement($row->sql);
            }
        } finally {
            DB::statement('PRAGMA legacy_alter_table = OFF');
            DB::statement('PRAGMA foreign_keys = ON');
        }
    }
};

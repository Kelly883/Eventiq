<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Audit hardening:
 * - audit_logs.target_name snapshot column (+ index for search)
 * - drop duplicate indexes taxing every append-only insert
 * - MySQL immutability trigger (sqlite/Postgres already have one from
 *   2026_08_16_000022; MySQL previously had none)
 *
 * Idempotent and driver-guarded. MySQL path written but not executed
 * in verification (no MySQL available locally).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    /** Indexes made redundant by composites that remain. */
    private const DUPLICATE_INDEXES = [
        'idx_audit_created_at',       // audit_logs_created_at_index remains
        'idx_audit_user_created',     // audit_logs_user_id_created_at_index remains
        'idx_audit_target',           // idx_audit_logs_target_type_target_id_created_at remains
        'idx_audit_action',           // audit_logs_action_created_at_index remains
        'audit_logs_user_id_index',   // leading column of user_id+created_at composite
    ];

    public function up(): void
    {
        if (! $this->tableExists('audit_logs')) {
            return;
        }

        if (! $this->columnExists('audit_logs', 'target_name')) {
            Schema::table('audit_logs', function (Blueprint $table) {
                $table->string('target_name')->nullable();
            });
        }

        if (! $this->indexExists('audit_logs', 'audit_logs_target_name_index')) {
            Schema::table('audit_logs', function (Blueprint $table) {
                $table->index('target_name', 'audit_logs_target_name_index');
            });
        }

        foreach (self::DUPLICATE_INDEXES as $index) {
            if ($this->indexExists('audit_logs', $index)) {
                Schema::table('audit_logs', function (Blueprint $table) use ($index) {
                    $table->dropIndex($index);
                });
            }
        }

        if (DB::getDriverName() === 'mysql') {
            DB::statement('DROP TRIGGER IF EXISTS trg_audit_logs_prevent_update');
            DB::statement(
                "CREATE TRIGGER trg_audit_logs_prevent_update BEFORE UPDATE ON audit_logs "
                ."FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' "
                ."SET MESSAGE_TEXT = 'audit_logs is immutable'; END"
            );
        }
    }

    public function down(): void
    {
        if (! $this->tableExists('audit_logs')) {
            return;
        }

        if (DB::getDriverName() === 'mysql') {
            DB::statement('DROP TRIGGER IF EXISTS trg_audit_logs_prevent_update');
        }

        // Duplicate indexes are intentionally not recreated.
        if ($this->indexExists('audit_logs', 'audit_logs_target_name_index')) {
            Schema::table('audit_logs', function (Blueprint $table) {
                $table->dropIndex('audit_logs_target_name_index');
            });
        }

        if ($this->columnExists('audit_logs', 'target_name')) {
            Schema::table('audit_logs', function (Blueprint $table) {
                $table->dropColumn('target_name');
            });
        }
    }

    private function indexExists(string $table, string $index): bool
    {
        $driver = DB::getDriverName();

        return match ($driver) {
            'sqlite' => DB::selectOne(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name = ?",
                [$table, $index]
            ) !== null,
            'pgsql' => DB::selectOne(
                'SELECT indexname FROM pg_indexes WHERE tablename = ? AND indexname = ?',
                [$table, $index]
            ) !== null,
            'mysql' => DB::selectOne(
                'SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
                [$table, $index]
            ) !== null,
            default => false,
        };
    }

    /**
     * Guarded introspection (favorites pattern, 2026-12-17 prod):
     * on managed Postgres an introspection statement can fail; that
     * must not abort the migration — fall back to pg_catalog /
     * information_schema, then to "absent" so guarded DDL proceeds
     * and any real collision fails loudly with its root error.
     */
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

    private function columnExists(string $table, string $column): bool
    {
        try {
            return Schema::hasColumn($table, $column);
        } catch (\Throwable) {
            try {
                return DB::selectOne(
                    'SELECT 1 AS x FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?',
                    [$table, $column]
                ) !== null;
            } catch (\Throwable) {
                return false;
            }
        }
    }

};

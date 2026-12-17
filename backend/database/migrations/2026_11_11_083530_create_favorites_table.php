<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Favorites table.
 *
 * NOTE (2026-12-17): this migration originally used foreignId() for
 * user_id, but users.id is a UUID — on Postgres the FK creation failed
 * and aborted the transaction, which blocked this and every later
 * migration in production. It never succeeded on Postgres, so it is
 * corrected in place: user_id is a UUID FK, event_id stays bigint
 * (events.id is bigint). If a favorites table already exists with the
 * wrong user_id type (e.g. MySQL/SQLite partial application), it is
 * rebuilt, preserving rows that reference real users/events.
 */
return new class extends Migration
{
    // Disable the implicit transaction wrapper, like 306 other migrations
    // in this repo: on managed Postgres (Neon/Render) an introspection
    // statement can fail (catalog permissions / pooler behaviour), which
    // aborts the outer transaction and makes the subsequent CREATE TABLE
    // fail with SQLSTATE[25P02] "current transaction is aborted" —
    // observed in production 2026-12-17T11:48Z. Each statement here is
    // idempotent/guarded, so autocommit is safe and re-runnable.
    public $withinTransaction = false;

    public function up(): void
    {
        if (! $this->tableExists('favorites')) {
            $this->dropOrphanSequence('favorites_id_seq');
            $this->createTable('favorites');

            return;
        }

        if ($this->userIdColumnIsUuidCompatible()) {
            return; // Already correct (e.g. manually fixed / re-run).
        }

        // Existing table with a bigint/integer user_id: rebuild it with
        // the correct schema, copying rows that still reference a real
        // user and event. Rows whose user_id cannot be a user UUID are
        // orphans by construction (they could never join to users) and
        // are dropped.
        Schema::dropIfExists('favorites_rebuild');
        $this->createTable('favorites_rebuild');

        $driver = DB::connection()->getDriverName();
        if ($driver === 'pgsql') {
            DB::statement(<<<'SQL'
                INSERT INTO favorites_rebuild (id, user_id, event_id, created_at, updated_at)
                SELECT f.id, f.user_id::text::uuid, f.event_id, f.created_at, f.updated_at
                FROM favorites f
                WHERE f.user_id::text ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                  AND EXISTS (SELECT 1 FROM users u WHERE u.id = f.user_id::text::uuid)
                  AND EXISTS (SELECT 1 FROM events e WHERE e.id = f.event_id)
                ON CONFLICT (user_id, event_id) DO NOTHING
            SQL);
            DB::statement("SELECT setval(pg_get_serial_sequence('favorites_rebuild', 'id'), COALESCE((SELECT MAX(id) FROM favorites_rebuild), 1))");
        } elseif ($driver === 'mysql') {
            DB::statement(<<<'SQL'
                INSERT IGNORE INTO favorites_rebuild (id, user_id, event_id, created_at, updated_at)
                SELECT f.id, f.user_id, f.event_id, f.created_at, f.updated_at
                FROM favorites f
                WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = f.user_id)
                  AND EXISTS (SELECT 1 FROM events e WHERE e.id = f.event_id)
            SQL);
        } else { // sqlite
            DB::statement(<<<'SQL'
                INSERT OR IGNORE INTO favorites_rebuild (id, user_id, event_id, created_at, updated_at)
                SELECT f.id, CAST(f.user_id AS TEXT), f.event_id, f.created_at, f.updated_at
                FROM favorites f
                WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = CAST(f.user_id AS TEXT))
                  AND EXISTS (SELECT 1 FROM events e WHERE e.id = f.event_id)
            SQL);
        }

        Schema::drop('favorites');
        Schema::rename('favorites_rebuild', 'favorites');
    }

    public function down(): void
    {
        Schema::dropIfExists('favorites');
    }

    private function createTable(string $name): void
    {
        // Match the FK column types to the referenced PK types actually
        // present (prod may differ from a fresh install: users.id could
        // be varchar, events.id could be uuid). Integrity is preserved —
        // the FK constraint is always created, only the column type
        // adapts. Defaults (uuid/bigint) apply when introspection fails.
        $userIdType = $this->referencedIdType('users', 'uuid');
        $eventIdType = $this->referencedIdType('events', 'bigint');

        Schema::create($name, function (Blueprint $table) use ($userIdType, $eventIdType) {
            $table->id();
            $this->foreignColumn($table, 'user_id', 'users', $userIdType);
            $this->foreignColumn($table, 'event_id', 'events', $eventIdType);
            $table->timestamps();

            $table->unique(['user_id', 'event_id']);
        });
    }

    private function foreignColumn(Blueprint $table, string $column, string $references, string $type): void
    {
        match ($type) {
            'uuid' => $table->foreignUuid($column)->constrained($references)->cascadeOnDelete(),
            'bigint', 'integer' => $table->foreignId($column)->constrained($references)->cascadeOnDelete(),
            default => $table->string($column, 36)->index(),
        };

        if (! in_array($type, ['uuid', 'bigint', 'integer'], true)) {
            $table->foreign($column)->references('id')->on($references)->cascadeOnDelete();
        }
    }

    /** Base type name of $table.id on Postgres ('uuid'|'bigint'|...). */
    private function referencedIdType(string $table, string $default): string
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            return $default;
        }

        try {
            $type = DB::selectOne(
                "SELECT t.typname AS t FROM pg_attribute a
                 JOIN pg_class c ON c.oid = a.attrelid
                 JOIN pg_namespace n ON n.oid = c.relnamespace
                 JOIN pg_type t ON t.oid = a.atttypid
                 WHERE n.nspname = current_schema() AND c.relname = ? AND a.attname = 'id'",
                [$table]
            )?->t;

            return match ($type) {
                'uuid' => 'uuid',
                'int8' => 'bigint',
                'int4', 'int2' => 'integer',
                null => $default,
                default => 'string',
            };
        } catch (\Throwable) {
            return $default;
        }
    }

    private function tableExists(string $table): bool
    {
        try {
            return Schema::hasTable($table);
        } catch (\Throwable) {
            // Introspection failure on managed PG must not block creation
            // (same pattern as create_users_table). If the table really
            // exists, CREATE TABLE fails loudly with 42P07 instead.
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

    /** Drop a leftover bigserial sequence with no owning table. */
    private function dropOrphanSequence(string $sequence): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            return;
        }

        try {
            $orphan = DB::selectOne(
                "SELECT 1 AS x FROM pg_class s
                 JOIN pg_namespace n ON n.oid = s.relnamespace
                 WHERE s.relname = ? AND s.relkind = 'S' AND n.nspname = current_schema()
                   AND NOT EXISTS (
                       SELECT 1 FROM pg_depend d
                       WHERE d.objid = s.oid AND d.deptype IN ('a', 'i')
                   )",
                [$sequence]
            );
            if ($orphan !== null) {
                DB::statement('DROP SEQUENCE IF EXISTS "'.$sequence.'"');
            }
        } catch (\Throwable) {
            // Best effort: CREATE TABLE will surface any real collision.
        }
    }

    private function userIdColumnIsUuidCompatible(): bool
    {
        $driver = DB::connection()->getDriverName();

        if ($driver === 'pgsql') {
            $type = DB::selectOne(
                "SELECT data_type FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'favorites' AND column_name = 'user_id'"
            )?->data_type;

            // Compatible when it matches the referenced users.id type
            // (uuid normally; varchar/bigint on legacy prod schemas).
            return match ($this->referencedIdType('users', 'uuid')) {
                'uuid' => $type === 'uuid',
                'bigint', 'integer' => in_array($type, ['bigint', 'integer'], true),
                default => in_array($type, ['character varying', 'character', 'text'], true),
            };
        }

        if ($driver === 'mysql') {
            $type = DB::selectOne(
                'SELECT DATA_TYPE AS t FROM information_schema.COLUMNS
                 WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['favorites', 'user_id']
            )?->t;

            return in_array($type, ['char', 'varchar'], true);
        }

        // sqlite: type affinity — a varchar/uuid declared column is fine,
        // an integer/bigint declared column needs the rebuild so declared
        // types match.
        foreach (DB::select("PRAGMA table_info('favorites')") as $column) {
            if ($column->name === 'user_id') {
                return ! str_contains(strtolower((string) $column->type), 'int');
            }
        }

        return false;
    }
};

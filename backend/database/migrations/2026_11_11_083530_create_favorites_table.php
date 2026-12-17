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
    public function up(): void
    {
        if (! Schema::hasTable('favorites')) {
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
        Schema::create($name, function (Blueprint $table) {
            $table->id();
            $table->foreignUuid('user_id')->constrained('users')->cascadeOnDelete();
            $table->foreignId('event_id')->constrained('events')->cascadeOnDelete();
            $table->timestamps();

            $table->unique(['user_id', 'event_id']);
        });
    }

    private function userIdColumnIsUuidCompatible(): bool
    {
        $driver = DB::connection()->getDriverName();

        if ($driver === 'pgsql') {
            $type = DB::selectOne(
                "SELECT data_type FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'favorites' AND column_name = 'user_id'"
            )?->data_type;

            return $type === 'uuid';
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

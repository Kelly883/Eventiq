<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * - webhooks.organizer_id: uuid FK users -> bigint FK organizers (same
 *   semantics as api_keys.organizer_id). Rows whose user has no organizer
 *   are kept with organizer_id null + status 'disabled' (never fire).
 * - webhooks.secret: widened to text and existing plaintext values
 *   encrypted in place (model uses `encrypted` cast; APP_KEY must not
 *   change between this migration and runtime).
 * - webhooks.deleted_at (soft deletes preserve delivery history).
 * - webhook_delivery_logs.event_id + unique(webhook_id,event_id,attempt),
 *   duration_ms/created_at nullable with defaults handled by the model.
 * - api_keys.key_hash_index unique (duplicate raw keys revoked + nulled).
 * Idempotent / partial-apply safe; driver-aware (pgsql/sqlite/mysql).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $this->unifyWebhookOwnership();
        $this->encryptWebhookSecrets();
        $this->webhookSoftDeletesAndIndexes();
        $this->deliveryLogColumns();
        $this->apiKeyHashIndexUnique();
    }

    public function down(): void
    {
        // Best-effort reverse. Unmapped (null organizer) rows and revoked
        // duplicate keys cannot be restored to their pre-migration state.
        if ($this->tableExists('api_keys')) {
            try {
                Schema::table('api_keys', fn (Blueprint $t) => $t->dropUnique(['key_hash_index']));
            } catch (\Throwable) {
            }
            try {
                Schema::table('api_keys', fn (Blueprint $t) => $t->index('key_hash_index'));
            } catch (\Throwable) {
            }
        }
        if ($this->tableExists('webhook_delivery_logs') && $this->columnExists('webhook_delivery_logs', 'event_id')) {
            try {
                Schema::table('webhook_delivery_logs', fn (Blueprint $t) => $t->dropUnique('webhook_delivery_event_attempt_unique'));
            } catch (\Throwable) {
            }
            Schema::table('webhook_delivery_logs', fn (Blueprint $t) => $t->dropColumn('event_id'));
        }
        if ($this->tableExists('webhooks')) {
            // Decrypt secrets back to plaintext before dropping encryption.
            foreach (DB::table('webhooks')->select('id', 'secret')->get() as $row) {
                try {
                    DB::table('webhooks')->where('id', $row->id)
                        ->update(['secret' => Crypt::decryptString($row->secret)]);
                } catch (\Throwable) {
                }
            }
            if ($this->columnExists('webhooks', 'deleted_at')) {
                Schema::table('webhooks', fn (Blueprint $t) => $t->dropColumn('deleted_at'));
            }
            $this->restoreUserOwnership();
        }
    }

    // ------------------------------------------------------------------

    private function unifyWebhookOwnership(): void
    {
        if (! $this->tableExists('webhooks') || ! $this->columnExists('webhooks', 'organizer_id')) {
            return;
        }
        if ($this->columnType('webhooks', 'organizer_id') === 'bigint') {
            return; // already unified
        }

        $driver = DB::getDriverName();
        if ($driver === 'sqlite') {
            $this->rebuildWebhooksSqlite();

            return;
        }

        if (! $this->columnExists('webhooks', 'organizer_id_new')) {
            Schema::table('webhooks', fn (Blueprint $t) => $t->unsignedBigInteger('organizer_id_new')->nullable());
        }
        // Map user uuid -> organizer id.
        if ($driver === 'pgsql') {
            DB::statement(
                'UPDATE webhooks w SET organizer_id_new = o.id FROM organizers o '.
                'WHERE o.user_id::text = w.organizer_id::text AND w.organizer_id_new IS NULL'
            );
        } else { // mysql
            DB::statement(
                'UPDATE webhooks w JOIN organizers o ON o.user_id = w.organizer_id '.
                'SET w.organizer_id_new = o.id WHERE w.organizer_id_new IS NULL'
            );
        }
        DB::table('webhooks')->whereNull('organizer_id_new')
            ->update(['status' => 'disabled']);

        $this->dropForeignKeys('webhooks', 'organizer_id');
        Schema::table('webhooks', fn (Blueprint $t) => $t->dropColumn('organizer_id'));
        Schema::table('webhooks', fn (Blueprint $t) => $t->renameColumn('organizer_id_new', 'organizer_id'));
        Schema::table('webhooks', function (Blueprint $t) {
            $t->foreign('organizer_id')->references('id')->on('organizers')->cascadeOnDelete();
            $t->index(['organizer_id', 'status'], 'webhooks_organizer_status_index');
        });
    }

    private function rebuildWebhooksSqlite(): void
    {
        $columns = Schema::getColumnListing('webhooks');
        $has = fn ($c) => in_array($c, $columns, true);

        DB::statement('PRAGMA foreign_keys = OFF');
        try {
            Schema::dropIfExists('webhooks_new');
            Schema::create('webhooks_new', function (Blueprint $t) use ($has) {
                $t->uuid('id')->primary();
                $t->unsignedBigInteger('organizer_id')->nullable();
                $t->string('url');
                $t->text('secret');
                $t->json('subscribed_events');
                $t->string('status')->default('active');
                $t->timestamp('last_failure_at')->nullable();
                $t->integer('failure_count')->default(0);
                if ($has('description')) {
                    $t->text('description')->nullable();
                }
                if ($has('timeout_seconds')) {
                    $t->integer('timeout_seconds')->default(30);
                }
                if ($has('retry_policy')) {
                    $t->json('retry_policy')->nullable();
                }
                if ($has('last_success_at')) {
                    $t->timestamp('last_success_at')->nullable();
                }
                $t->timestamps();
                $t->foreign('organizer_id')->references('id')->on('organizers')->cascadeOnDelete();
                $t->index(['organizer_id', 'status'], 'webhooks_organizer_status_index');
            });

            $shared = array_values(array_intersect($columns, Schema::getColumnListing('webhooks_new')));
            $shared = array_diff($shared, ['organizer_id']);
            $cols = implode(', ', array_map(fn ($c) => '"'.$c.'"', $shared));
            DB::statement(
                "INSERT INTO webhooks_new ({$cols}, organizer_id) ".
                "SELECT {$cols}, (SELECT o.id FROM organizers o WHERE o.user_id = webhooks.organizer_id) FROM webhooks"
            );
            DB::table('webhooks_new')->whereNull('organizer_id')->update(['status' => 'disabled']);
            Schema::drop('webhooks');
            Schema::rename('webhooks_new', 'webhooks');
        } finally {
            DB::statement('PRAGMA foreign_keys = ON');
        }
    }

    private function restoreUserOwnership(): void
    {
        if ($this->columnType('webhooks', 'organizer_id') !== 'bigint') {
            return;
        }
        $driver = DB::getDriverName();
        if ($driver === 'sqlite') {
            // Lossy: only rows with an organizer can map back to a user.
            DB::statement('PRAGMA foreign_keys = OFF');
            try {
                $rows = DB::table('webhooks')->get();
                Schema::dropIfExists('webhooks_old');
                Schema::create('webhooks_old', function (Blueprint $t) {
                    $t->uuid('id')->primary();
                    $t->uuid('organizer_id')->nullable();
                    $t->string('url');
                    $t->string('secret');
                    $t->json('subscribed_events');
                    $t->string('status')->default('active');
                    $t->timestamp('last_failure_at')->nullable();
                    $t->integer('failure_count')->default(0);
                    $t->text('description')->nullable();
                    $t->integer('timeout_seconds')->default(30);
                    $t->json('retry_policy')->nullable();
                    $t->timestamp('last_success_at')->nullable();
                    $t->timestamps();
                });
                foreach ($rows as $row) {
                    $userId = $row->organizer_id
                        ? DB::table('organizers')->where('id', $row->organizer_id)->value('user_id')
                        : null;
                    DB::table('webhooks_old')->insert([
                        'id' => $row->id, 'organizer_id' => $userId, 'url' => $row->url,
                        'secret' => $row->secret, 'subscribed_events' => $row->subscribed_events,
                        'status' => $row->status, 'last_failure_at' => $row->last_failure_at,
                        'failure_count' => $row->failure_count, 'description' => $row->description ?? null,
                        'timeout_seconds' => $row->timeout_seconds ?? 30,
                        'retry_policy' => $row->retry_policy ?? null,
                        'last_success_at' => $row->last_success_at ?? null,
                        'created_at' => $row->created_at, 'updated_at' => $row->updated_at,
                    ]);
                }
                Schema::drop('webhooks');
                Schema::rename('webhooks_old', 'webhooks');
            } finally {
                DB::statement('PRAGMA foreign_keys = ON');
            }

            return;
        }
        if (! $this->columnExists('webhooks', 'organizer_id_new')) {
            Schema::table('webhooks', fn (Blueprint $t) => $t->uuid('organizer_id_new')->nullable());
        }
        if ($driver === 'pgsql') {
            DB::statement('UPDATE webhooks w SET organizer_id_new = o.user_id FROM organizers o WHERE o.id = w.organizer_id');
        } else {
            DB::statement('UPDATE webhooks w JOIN organizers o ON o.id = w.organizer_id SET w.organizer_id_new = o.user_id');
        }
        $this->dropForeignKeys('webhooks', 'organizer_id');
        Schema::table('webhooks', fn (Blueprint $t) => $t->dropColumn('organizer_id'));
        Schema::table('webhooks', fn (Blueprint $t) => $t->renameColumn('organizer_id_new', 'organizer_id'));
    }

    private function encryptWebhookSecrets(): void
    {
        if (! $this->tableExists('webhooks')) {
            return;
        }
        if (DB::getDriverName() === 'pgsql') {
            DB::statement('ALTER TABLE webhooks ALTER COLUMN secret TYPE text');
        } elseif (DB::getDriverName() === 'mysql') {
            DB::statement('ALTER TABLE webhooks MODIFY secret TEXT NOT NULL');
        }
        foreach (DB::table('webhooks')->select('id', 'secret')->get() as $row) {
            if ($row->secret === null || $row->secret === '') {
                continue;
            }
            try {
                Crypt::decryptString($row->secret);
                continue; // already encrypted
            } catch (\Throwable) {
            }
            DB::table('webhooks')->where('id', $row->id)
                ->update(['secret' => Crypt::encryptString($row->secret)]);
        }
    }

    private function webhookSoftDeletesAndIndexes(): void
    {
        if (! $this->tableExists('webhooks')) {
            return;
        }
        if (! $this->columnExists('webhooks', 'deleted_at')) {
            Schema::table('webhooks', fn (Blueprint $t) => $t->softDeletes());
        }
    }

    private function deliveryLogColumns(): void
    {
        if (! $this->tableExists('webhook_delivery_logs')) {
            return;
        }
        if (! $this->columnExists('webhook_delivery_logs', 'event_id')) {
            Schema::table('webhook_delivery_logs', fn (Blueprint $t) => $t->uuid('event_id')->nullable());
        }
        // Backfill so the unique index can be created.
        foreach (DB::table('webhook_delivery_logs')->whereNull('event_id')->pluck('id') as $id) {
            DB::table('webhook_delivery_logs')->where('id', $id)
                ->update(['event_id' => (string) \Illuminate\Support\Str::uuid()]);
        }
        if (DB::getDriverName() === 'pgsql') {
            DB::statement('ALTER TABLE webhook_delivery_logs ALTER COLUMN duration_ms DROP NOT NULL');
            DB::statement('ALTER TABLE webhook_delivery_logs ALTER COLUMN created_at DROP NOT NULL');
        } elseif (DB::getDriverName() === 'mysql') {
            DB::statement('ALTER TABLE webhook_delivery_logs MODIFY duration_ms INT NULL');
            DB::statement('ALTER TABLE webhook_delivery_logs MODIFY created_at TIMESTAMP NULL');
        }
        // sqlite: NOT NULL remains at DB level; model always sets both.
        try {
            Schema::table('webhook_delivery_logs', function (Blueprint $t) {
                $t->unique(['webhook_id', 'event_id', 'attempt_number'], 'webhook_delivery_event_attempt_unique');
            });
        } catch (\Throwable) {
            // already exists (partial re-run)
        }
    }

    private function apiKeyHashIndexUnique(): void
    {
        if (! $this->tableExists('api_keys') || ! $this->columnExists('api_keys', 'key_hash_index')) {
            return;
        }
        // Duplicate hash index = same raw key issued twice. Keep earliest,
        // revoke + null the rest so the unique index can be built.
        $dupes = DB::table('api_keys')
            ->whereNotNull('key_hash_index')
            ->select('key_hash_index')
            ->groupBy('key_hash_index')
            ->havingRaw('COUNT(*) > 1')
            ->pluck('key_hash_index');
        foreach ($dupes as $hash) {
            $ids = DB::table('api_keys')->where('key_hash_index', $hash)
                ->orderBy('id')->pluck('id');
            DB::table('api_keys')->whereIn('id', $ids->skip(1))->update([
                'key_hash_index' => null,
                'revoked_at' => DB::raw('COALESCE(revoked_at, CURRENT_TIMESTAMP)'),
            ]);
        }
        try {
            Schema::table('api_keys', fn (Blueprint $t) => $t->dropIndex(['key_hash_index']));
        } catch (\Throwable) {
        }
        try {
            Schema::table('api_keys', fn (Blueprint $t) => $t->unique('key_hash_index'));
        } catch (\Throwable) {
            // already unique
        }
    }

    private function columnType(string $table, string $column): ?string
    {
        $driver = DB::getDriverName();
        if ($driver === 'pgsql') {
            $type = DB::selectOne(
                'SELECT data_type FROM information_schema.columns WHERE table_name = ? AND column_name = ?',
                [$table, $column]
            )?->data_type;

            return $type === 'bigint' || $type === 'integer' ? 'bigint' : $type;
        }
        if ($driver === 'sqlite') {
            foreach (DB::select("PRAGMA table_info({$table})") as $col) {
                if ($col->name === $column) {
                    $type = strtolower($col->type);

                    return str_contains($type, 'int') ? 'bigint' : $type;
                }
            }

            return null;
        }
        $type = DB::selectOne(
            'SELECT data_type FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?',
            [$table, $column]
        )?->data_type;

        return in_array($type, ['bigint', 'int'], true) ? 'bigint' : $type;
    }

    private function dropForeignKeys(string $table, string $column): void
    {
        $driver = DB::getDriverName();
        if ($driver === 'pgsql') {
            $constraints = DB::select(
                'SELECT conname FROM pg_constraint WHERE conrelid = ?::regclass AND contype = ? '.
                'AND conkey @> ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = ?::regclass AND attname = ?)]',
                [$table, 'f', $table, $column]
            );
            foreach ($constraints as $c) {
                DB::statement("ALTER TABLE {$table} DROP CONSTRAINT \"{$c->conname}\"");
            }
            // Indexes on the old column go with it on drop; nothing else needed.
        } elseif ($driver === 'mysql') {
            $constraints = DB::select(
                'SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE '.
                'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL',
                [$table, $column]
            );
            foreach ($constraints as $c) {
                DB::statement("ALTER TABLE {$table} DROP FOREIGN KEY `{$c->name}`");
            }
        }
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

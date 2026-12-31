<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    // Disable the implicit transaction wrapper for this migration.
    // On managed PostgreSQL (Render, RDS, etc.), a prior statement failure
    // in the same transaction aborts the entire transaction, causing
    // subsequent CREATE TABLE/ALTER TABLE to fail with "current transaction is aborted".
    // By opting out, each statement runs in its own autocommit transaction.
    public $withinTransaction = false;

    /**
     * Security audit 2026-12-30 finding #80: index creation failure was
     * caught and only Log::warning()'d, so the migration was recorded
     * as run with the uniqueness constraint silently absent (the MySQL
     * branch also used MariaDB-only CREATE INDEX IF NOT EXISTS syntax,
     * invalid on MySQL). Null gateway ids were backfilled to '' with a
     * '' default, making token-less methods collide under the index.
     *
     * Residuals fixed here:
     *  - The MySQL variant unique(user, gateway, token, deleted_at)
     *    still collided when two soft-deletes of the same token landed
     *    in the same second (deleted_at precision), including a later
     *    re-add + delete. MySQL/MariaDB now get a generated
     *    active_gateway_token column (token while active, NULL while
     *    trashed) and the unique index sits on that, mirroring the
     *    partial index used on Postgres/SQLite.
     *  - An existing index with the right NAME but the wrong
     *    definition (non-unique, wrong columns, or non-partial)
     *    previously satisfied hasIndex() and the migration passed
     *    with no real constraint. The definition is verified and a
     *    wrong index is dropped and recreated.
     *  - Legacy '' gateway ids are nullified (token-less methods are
     *    distinct under a unique index) instead of being
     *    de-duplicated away as if they were the same token.
     *  - Active duplicates are de-duplicated (newest kept) before
     *    creation, and the migration throws if the verified index
     *    does not exist afterwards instead of being marked run
     *    without the constraint. Re-running after a failure is safe.
     */
    public function up(): void
    {
        if (! Schema::hasTable('payment_methods')) {
            return;
        }

        if (! Schema::hasColumn('payment_methods', 'gateway_payment_method_id')) {
            Schema::table('payment_methods', function (Blueprint $table) {
                $table->string('gateway_payment_method_id')->nullable()->after('gateway');
            });
        }

        // '' is the legacy backfill for "no token", not a shared token.
        DB::table('payment_methods')
            ->where('gateway_payment_method_id', '')
            ->update(['gateway_payment_method_id' => null]);

        $this->dedupeActiveDuplicates();

        $index = 'idx_payment_methods_user_gateway_token';
        $driver = DB::getDriverName();

        if ($driver === 'mysql') {
            $this->ensureGeneratedActiveTokenColumn();
        }

        if (Schema::hasIndex('payment_methods', $index)
            && ! $this->indexDefinitionIsCorrect($index, $driver)) {
            $this->dropIndex($index, $driver);
        }

        if (! Schema::hasIndex('payment_methods', $index)) {
            if ($driver === 'mysql') {
                DB::statement(
                    "CREATE UNIQUE INDEX {$index} ON payment_methods "
                    .'(user_id, gateway, active_gateway_token)'
                );
            } else {
                DB::statement(
                    "CREATE UNIQUE INDEX IF NOT EXISTS {$index} ON payment_methods "
                    .'(user_id, gateway, gateway_payment_method_id) WHERE deleted_at IS NULL'
                );
            }
        }

        if (! $this->indexDefinitionIsCorrect($index, $driver)) {
            throw new RuntimeException(
                "payment_methods unique index {$index} could not be created; "
                .'refusing to mark this migration run without the constraint.'
            );
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable('payment_methods')) {
            return;
        }

        $index = 'idx_payment_methods_user_gateway_token';
        if (Schema::hasIndex('payment_methods', $index)) {
            $this->dropIndex($index, DB::getDriverName());
        }
        if (DB::getDriverName() === 'mysql'
            && Schema::hasColumn('payment_methods', 'active_gateway_token')) {
            DB::statement('ALTER TABLE payment_methods DROP COLUMN active_gateway_token');
        }
    }

    private function dropIndex(string $index, string $driver): void
    {
        if ($driver === 'mysql') {
            DB::statement("DROP INDEX {$index} ON payment_methods");
        } elseif ($driver === 'pgsql') {
            // Blueprint-created uniques are constraints on
            // Postgres; DROP INDEX alone fails 2BP01.
            DB::statement("ALTER TABLE payment_methods DROP CONSTRAINT IF EXISTS {$index}");
            DB::statement("DROP INDEX IF EXISTS {$index}");
        } else {
            DB::statement("DROP INDEX IF EXISTS {$index}");
        }
    }

    /**
     * MySQL/MariaDB have no partial indexes: a stored generated
     * column carries the token only while the row is active, so
     * the unique index ignores trashed rows exactly like the
     * Postgres/SQLite partial index.
     */
    private function ensureGeneratedActiveTokenColumn(): void
    {
        if (Schema::hasColumn('payment_methods', 'active_gateway_token')) {
            $generated = DB::selectOne(
                'SELECT EXTRA FROM information_schema.COLUMNS '
                .'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['payment_methods', 'active_gateway_token']
            );
            if (! $generated || ! str_contains(strtoupper((string) $generated->EXTRA), 'GENERATED')) {
                throw new RuntimeException(
                    'payment_methods.active_gateway_token exists but is not a generated '
                    .'column; refusing to build the unique index on a writable column.'
                );
            }

            return;
        }

        $length = 255;
        foreach (Schema::getColumns('payment_methods') as $column) {
            if (($column['name'] ?? null) === 'gateway_payment_method_id'
                && ! empty($column['length'])) {
                $length = (int) $column['length'];
            }
        }

        DB::statement(
            "ALTER TABLE payment_methods ADD COLUMN active_gateway_token VARCHAR({$length}) "
            .'GENERATED ALWAYS AS (IF(deleted_at IS NULL, gateway_payment_method_id, NULL)) STORED'
        );
    }

    /**
     * Verify uniqueness, columns and (on Postgres/SQLite) the
     * partial predicate — name alone proves nothing.
     */
    private function indexDefinitionIsCorrect(string $index, string $driver): bool
    {
        $expected = $driver === 'mysql'
            ? ['user_id', 'gateway', 'active_gateway_token']
            : ['user_id', 'gateway', 'gateway_payment_method_id'];

        foreach (Schema::getIndexes('payment_methods') as $candidate) {
            if (($candidate['name'] ?? null) !== $index) {
                continue;
            }
            if (empty($candidate['unique'])
                || array_values($candidate['columns'] ?? []) !== $expected) {
                return false;
            }
            if ($driver === 'pgsql') {
                $definition = DB::selectOne(
                    'SELECT indexdef FROM pg_indexes WHERE tablename = ? AND indexname = ?',
                    ['payment_methods', $index]
                );

                return $definition
                    && str_contains(strtolower((string) $definition->indexdef), 'deleted_at is null');
            }
            if ($driver === 'sqlite') {
                $definition = DB::selectOne(
                    "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?",
                    [$index]
                );

                return $definition
                    && str_contains(strtolower((string) $definition->sql), 'deleted_at is null');
            }

            return true;
        }

        return false;
    }

    /**
     * Soft-delete older active duplicates of
     * (user_id, gateway, gateway_payment_method_id), keeping the most
     * recently updated row, so index creation cannot fail on
     * pre-existing duplicates. NULL user/gateway/token rows are
     * distinct under a unique index and are left alone.
     */
    private function dedupeActiveDuplicates(): void
    {
        if (! Schema::hasColumn('payment_methods', 'deleted_at')) {
            return;
        }

        $groups = DB::table('payment_methods')
            ->whereNull('deleted_at')
            ->whereNotNull('user_id')
            ->whereNotNull('gateway')
            ->whereNotNull('gateway_payment_method_id')
            ->select('user_id', 'gateway', 'gateway_payment_method_id')
            ->groupBy('user_id', 'gateway', 'gateway_payment_method_id')
            ->havingRaw('COUNT(*) > 1')
            ->get();

        foreach ($groups as $group) {
            $keep = DB::table('payment_methods')
                ->where('user_id', $group->user_id)
                ->where('gateway', $group->gateway)
                ->where('gateway_payment_method_id', $group->gateway_payment_method_id)
                ->whereNull('deleted_at')
                ->orderByDesc('updated_at')
                ->orderByDesc('created_at')
                ->orderByDesc('id')
                ->value('id');

            $attrs = ['deleted_at' => now(), 'updated_at' => now()];
            if (Schema::hasColumn('payment_methods', 'is_default')) {
                $attrs['is_default'] = false;
            }
            $removed = DB::table('payment_methods')
                ->where('user_id', $group->user_id)
                ->where('gateway', $group->gateway)
                ->where('gateway_payment_method_id', $group->gateway_payment_method_id)
                ->whereNull('deleted_at')
                ->where('id', '!=', $keep)
                ->update($attrs);

            if ($removed > 0) {
                Log::warning(
                    "payment_methods unique index: soft-deleted {$removed} duplicate "
                    .'saved payment method(s) for one user/gateway/token group.'
                );
            }
        }
    }
};

<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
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
     * Security audit 2026-12-30 finding #81: this migration dropped the
     * old (event_id, name) unique and then caught-and-ignored failure
     * to create the replacement, so a deploy with pre-existing
     * duplicate active tier names ended with no uniqueness at all and
     * the migration marked run.
     *
     * Residuals fixed here:
     *  - Deploy-block handling: duplicate active (event_id, name)
     *    rows abort BEFORE anything is dropped, with a bounded
     *    sample of the offending groups in the message so the
     *    operator can de-duplicate and re-run. Tier names are
     *    public, so duplicates are never silently renamed or
     *    soft-deleted here. NULL event/name rows are distinct
     *    under a unique index and no longer false-block the deploy.
     *  - The replacement index is created and verified BEFORE the
     *    old unique is dropped (they can coexist), so a creation
     *    failure never leaves the table with no constraint; a
     *    re-run after de-duplication converges from any partial
     *    state (old only, both, or replacement only).
     *  - An existing index with the right NAME but the wrong
     *    definition (non-unique, wrong columns, non-partial)
     *    previously satisfied hasIndex() and short-circuited the
     *    migration. The definition is verified; a wrong index is
     *    dropped and recreated.
     *  - The MySQL variant unique(event_id, name, deleted_at)
     *    collided when two soft-deletes of the same name landed in
     *    the same second. MySQL/MariaDB now get a generated
     *    active_name column (name while active, NULL while
     *    trashed), mirroring the Postgres/SQLite partial index.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ticket_tiers')) {
            return;
        }

        $index = 'ticket_tiers_event_name_deleted_at_unique';
        $driver = DB::getDriverName();

        if (! Schema::hasColumn('ticket_tiers', 'deleted_at')) {
            Schema::table('ticket_tiers', function (Blueprint $table) {
                $table->softDeletes();
            });
        }

        if ($driver === 'mysql') {
            $this->ensureGeneratedActiveNameColumn();
        }

        $replacementCorrect = $this->indexDefinitionIsCorrect($index, $driver);

        if (! $replacementCorrect) {
            $this->assertNoDuplicateActiveNames($index);

            if (Schema::hasIndex('ticket_tiers', $index)) {
                $this->dropIndex($index, $driver);
            }

            if ($driver === 'mysql') {
                DB::statement(
                    "CREATE UNIQUE INDEX {$index} ON ticket_tiers (event_id, active_name)"
                );
            } else {
                DB::statement(
                    "CREATE UNIQUE INDEX {$index} ON ticket_tiers (event_id, name) "
                    .'WHERE deleted_at IS NULL'
                );
            }

            if (! $this->indexDefinitionIsCorrect($index, $driver)) {
                throw new RuntimeException(
                    "ticket_tiers unique index {$index} could not be created; "
                    .'refusing to mark this migration run without the constraint. '
                    .'The previous unique constraint was left in place.'
                );
            }
        }

        // Replacement verified: now drop every old-style unique on
        // exactly (event_id, name), whatever it is named, so a
        // soft-deleted tier's name can be reused.
        foreach (Schema::getIndexes('ticket_tiers') as $candidate) {
            if (! empty($candidate['unique'])
                && ($candidate['name'] ?? null) !== $index
                && array_values($candidate['columns'] ?? []) === ['event_id', 'name']) {
                $this->dropIndex($candidate['name'], $driver);
            }
        }

        if (! $this->indexDefinitionIsCorrect($index, $driver)) {
            throw new RuntimeException(
                "ticket_tiers unique index {$index} is missing after the swap; "
                .'refusing to mark this migration run without the constraint.'
            );
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable('ticket_tiers')) {
            return;
        }

        $index = 'ticket_tiers_event_name_deleted_at_unique';
        $driver = DB::getDriverName();

        if (Schema::hasIndex('ticket_tiers', $index)) {
            $this->dropIndex($index, $driver);
        }
        if ($driver === 'mysql' && Schema::hasColumn('ticket_tiers', 'active_name')) {
            DB::statement('ALTER TABLE ticket_tiers DROP COLUMN active_name');
        }

        $hasOldUnique = false;
        foreach (Schema::getIndexes('ticket_tiers') as $candidate) {
            if (! empty($candidate['unique'])
                && array_values($candidate['columns'] ?? []) === ['event_id', 'name']) {
                $hasOldUnique = true;
            }
        }
        if (! $hasOldUnique) {
            // Restoring the non-soft-delete-aware unique can fail when a
            // soft-deleted tier shares a name with an active one; fail
            // loudly instead of silently leaving no constraint.
            Schema::table('ticket_tiers', function (Blueprint $table) {
                $table->unique(['event_id', 'name']);
            });
        }
    }

    /**
     * Fail the deploy before touching any constraint when active
     * duplicate names exist, naming a bounded sample so the
     * operator can fix exactly those tiers and re-run.
     */
    private function assertNoDuplicateActiveNames(string $index): void
    {
        $groups = DB::table('ticket_tiers')
            ->whereNull('deleted_at')
            ->whereNotNull('event_id')
            ->whereNotNull('name')
            ->select('event_id', 'name')
            ->selectRaw('COUNT(*) as duplicates')
            ->groupBy('event_id', 'name')
            ->havingRaw('COUNT(*) > 1')
            ->orderBy('event_id')
            ->orderBy('name')
            ->limit(6)
            ->get();

        if ($groups->isEmpty()) {
            return;
        }

        $sample = $groups->take(5)
            ->map(fn ($g) => "event {$g->event_id} name '{$g->name}' x{$g->duplicates}")
            ->implode('; ');
        $more = $groups->count() > 5 ? '; and more' : '';
        $oldUniquePresent = collect(Schema::getIndexes('ticket_tiers'))
            ->contains(fn ($candidate) => ! empty($candidate['unique'])
                && ($candidate['name'] ?? null) !== $index
                && array_values($candidate['columns'] ?? []) === ['event_id', 'name']);

        throw new RuntimeException(
            'ticket_tiers unique replacement refused: duplicate active '
            ."(event_id, name) group(s) exist ({$sample}{$more}). "
            .'De-duplicate tier names, then re-run; '
            .($oldUniquePresent
                ? 'the existing unique constraint was left in place.'
                : 'no unique constraint is currently in place, so re-running after de-duplication is required.')
        );
    }

    private function dropIndex(string $index, string $driver): void
    {
        if ($driver === 'mysql') {
            DB::statement("DROP INDEX {$index} ON ticket_tiers");
        } elseif ($driver === 'pgsql') {
            // A unique created via Blueprint is a CONSTRAINT on
            // Postgres; DROP INDEX on it fails 2BP01. Drop the
            // constraint first (no-op if it is a plain index),
            // then the index itself.
            DB::statement("ALTER TABLE ticket_tiers DROP CONSTRAINT IF EXISTS {$index}");
            DB::statement("DROP INDEX IF EXISTS {$index}");
        } else {
            DB::statement("DROP INDEX IF EXISTS {$index}");
        }
    }

    /**
     * MySQL/MariaDB have no partial indexes: a stored generated
     * column carries the name only while the row is active, so
     * the unique index ignores trashed rows exactly like the
     * Postgres/SQLite partial index.
     */
    private function ensureGeneratedActiveNameColumn(): void
    {
        if (Schema::hasColumn('ticket_tiers', 'active_name')) {
            $generated = DB::selectOne(
                'SELECT EXTRA FROM information_schema.COLUMNS '
                .'WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                ['ticket_tiers', 'active_name']
            );
            if (! $generated || ! str_contains(strtoupper((string) $generated->EXTRA), 'GENERATED')) {
                throw new RuntimeException(
                    'ticket_tiers.active_name exists but is not a generated '
                    .'column; refusing to build the unique index on a writable column.'
                );
            }

            return;
        }

        $length = 255;
        foreach (Schema::getColumns('ticket_tiers') as $column) {
            if (($column['name'] ?? null) === 'name' && ! empty($column['length'])) {
                $length = (int) $column['length'];
            }
        }

        DB::statement(
            "ALTER TABLE ticket_tiers ADD COLUMN active_name VARCHAR({$length}) "
            .'GENERATED ALWAYS AS (IF(deleted_at IS NULL, name, NULL)) STORED'
        );
    }

    /**
     * Verify uniqueness, columns and (on Postgres/SQLite) the
     * partial predicate — name alone proves nothing.
     */
    private function indexDefinitionIsCorrect(string $index, string $driver): bool
    {
        $expected = $driver === 'mysql'
            ? ['event_id', 'active_name']
            : ['event_id', 'name'];

        foreach (Schema::getIndexes('ticket_tiers') as $candidate) {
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
                    ['ticket_tiers', $index]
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
};

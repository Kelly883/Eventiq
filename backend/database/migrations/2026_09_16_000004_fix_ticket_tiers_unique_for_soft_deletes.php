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
     * Now duplicate active (event_id, name) rows abort the migration
     * BEFORE the old constraint is dropped (operator de-duplicates,
     * then re-runs), and the migration throws if the replacement
     * index does not exist afterwards. Tier names are public, so
     * duplicates are never silently renamed here.
     */
    public function up(): void
    {
        if (! Schema::hasTable('ticket_tiers')) {
            return;
        }

        $index = 'ticket_tiers_event_name_deleted_at_unique';
        if (Schema::hasIndex('ticket_tiers', $index)) {
            return;
        }
        if (! Schema::hasColumn('ticket_tiers', 'deleted_at')) {
            Schema::table('ticket_tiers', function (Blueprint $table) {
                $table->softDeletes();
            });
        }

        $duplicates = DB::table('ticket_tiers')
            ->whereNull('deleted_at')
            ->select('event_id', 'name')
            ->groupBy('event_id', 'name')
            ->havingRaw('COUNT(*) > 1')
            ->count();
        if ($duplicates > 0) {
            throw new RuntimeException(
                "ticket_tiers unique replacement refused: {$duplicates} duplicate active "
                .'(event_id, name) group(s) exist. De-duplicate tier names, then re-run; '
                .'the existing unique constraint was left in place.'
            );
        }

        // Drop the old unique that doesn't consider soft deletes.
        if (Schema::hasIndex('ticket_tiers', 'ticket_tiers_event_id_name_unique')) {
            Schema::table('ticket_tiers', function (Blueprint $table) {
                $table->dropUnique(['event_id', 'name']);
            });
        }

        // Replacement: same name allowed when one row is soft-deleted.
        // PostgreSQL/SQLite use a partial unique index; MySQL has no
        // partial indexes, so deleted_at joins the key.
        if (DB::getDriverName() === 'mysql') {
            Schema::table('ticket_tiers', function (Blueprint $table) use ($index) {
                $table->unique(['event_id', 'name', 'deleted_at'], $index);
            });
        } else {
            DB::statement(
                "CREATE UNIQUE INDEX {$index} ON ticket_tiers (event_id, name) "
                .'WHERE deleted_at IS NULL'
            );
        }

        if (! Schema::hasIndex('ticket_tiers', $index)) {
            throw new RuntimeException(
                "ticket_tiers unique index {$index} could not be created; "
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
        if (Schema::hasIndex('ticket_tiers', $index)) {
            Schema::table('ticket_tiers', function (Blueprint $table) use ($index) {
                $table->dropUnique($index);
            });
        }

        if (! Schema::hasIndex('ticket_tiers', 'ticket_tiers_event_id_name_unique')) {
            // Restoring the non-soft-delete-aware unique can fail when a
            // soft-deleted tier shares a name with an active one; fail
            // loudly instead of silently leaving no constraint.
            Schema::table('ticket_tiers', function (Blueprint $table) {
                $table->unique(['event_id', 'name']);
            });
        }
    }
};

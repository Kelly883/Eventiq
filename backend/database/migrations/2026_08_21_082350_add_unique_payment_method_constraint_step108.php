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
     * Now: the column is added nullable with no '' backfill, existing
     * active duplicates are de-duplicated (newest kept, older rows
     * soft-deleted) before the index is created, creation uses
     * driver-valid syntax, and the migration throws if the index does
     * not exist afterwards instead of being marked run without it.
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

        $this->dedupeActiveDuplicates();

        $index = 'idx_payment_methods_user_gateway_token';
        if (! Schema::hasIndex('payment_methods', $index)) {
            $driver = DB::getDriverName();
            if ($driver === 'mysql') {
                // MySQL: no partial indexes and no IF NOT EXISTS for
                // CREATE INDEX; deleted_at in the key lets a
                // soft-deleted method be re-added.
                DB::statement(
                    "CREATE UNIQUE INDEX {$index} ON payment_methods "
                    .'(user_id, gateway, gateway_payment_method_id, deleted_at)'
                );
            } else {
                DB::statement(
                    "CREATE UNIQUE INDEX IF NOT EXISTS {$index} ON payment_methods "
                    .'(user_id, gateway, gateway_payment_method_id) WHERE deleted_at IS NULL'
                );
            }
        }

        if (! Schema::hasIndex('payment_methods', $index)) {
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
        if (! Schema::hasIndex('payment_methods', $index)) {
            return;
        }
        if (DB::getDriverName() === 'mysql') {
            DB::statement("DROP INDEX {$index} ON payment_methods");
        } else {
            DB::statement("DROP INDEX IF EXISTS {$index}");
        }
    }

    /**
     * Soft-delete older active duplicates of
     * (user_id, gateway, gateway_payment_method_id), keeping the most
     * recently updated row, so index creation cannot fail on
     * pre-existing duplicates. NULL gateway ids are distinct under a
     * unique index and are left alone; '' ids (legacy backfill) are
     * indistinguishable duplicates and are de-duplicated.
     */
    private function dedupeActiveDuplicates(): void
    {
        if (! Schema::hasColumn('payment_methods', 'deleted_at')) {
            return;
        }

        $groups = DB::table('payment_methods')
            ->whereNull('deleted_at')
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
                ->value('id');

            $removed = DB::table('payment_methods')
                ->where('user_id', $group->user_id)
                ->where('gateway', $group->gateway)
                ->where('gateway_payment_method_id', $group->gateway_payment_method_id)
                ->whereNull('deleted_at')
                ->where('id', '!=', $keep)
                ->update([
                    'deleted_at' => now(),
                    'is_default' => false,
                    'updated_at' => now(),
                ]);

            if ($removed > 0) {
                Log::warning(
                    "payment_methods unique index: soft-deleted {$removed} duplicate "
                    .'saved payment method(s) for one user/gateway/token group.'
                );
            }
        }
    }
};

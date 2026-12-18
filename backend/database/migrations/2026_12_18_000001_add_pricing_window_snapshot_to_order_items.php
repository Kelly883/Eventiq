<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Snapshot which pricing window priced an order line, and whether that
 * line currently holds a quantity reservation against the window
 * (reserved at order creation, released exactly once on terminal
 * non-paid / full-refund transitions). unit_price already snapshots the
 * charged price; this links the line back to its window so quantity can
 * be released/re-reserved idempotently. Nullable: non-window lines and
 * all pre-existing orders have no window.
 *
 * 2026-12-18 prod deploy failure (batch 11, container crash-looping on
 * migrate in the entrypoint): this migration originally ran inside
 * Laravel's default migration transaction while doing schema
 * introspection (Schema::hasTable/hasColumn, and the column
 * introspection change() performs) and swallowing FK/index errors with
 * try/catch. On Neon Postgres behind the pooler that is the exact
 * pattern that aborted the transaction in the favorites and payout
 * migrations: the orders column-introspection query failed with
 * SQLSTATE 25P02 "current transaction is aborted" — a secondary error
 * masking whatever poisoned the transaction, with no PHP-visible root
 * error in the log. A swallowed FK/index failure inside a transaction
 * has the same effect: Postgres aborts the transaction and every later
 * statement (including commit) fails 25P02.
 *
 * Fix, same as the payout convergence: NO transaction anywhere in this
 * migration. Every statement runs in autocommit, introspection is safe,
 * a failure surfaces as the root error itself, and each step is
 * individually guarded so a rerun after any partial apply (manual
 * intervention, a future edit, a kill between steps) resumes instead
 * of failing on "already exists". Nothing is caught and swallowed.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        // orders.status was created as enum(pending, completed, failed,
        // refunded), but the lifecycle also writes expired / abandoned /
        // cancelled / partially_refunded / chargeback (expiry job, webhook
        // failure + refund/chargeback handling, reconciliation) — those
        // transitions fail against the enum check constraint. Widen to a
        // plain string; the set of statuses is enforced in code.
        if (Schema::hasTable('orders') && Schema::hasColumn('orders', 'status')) {
            if (DB::getDriverName() === 'pgsql') {
                // Laravel enum on Postgres is varchar + check constraint.
                // Drop the check first (autocommit, IF EXISTS is safe),
                // then widen the type with an explicit USING cast so a
                // real enum type — if any environment created one — also
                // converts instead of failing on an implicit cast.
                DB::statement(
                    'ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check'
                );
                DB::statement(
                    "ALTER TABLE orders ALTER COLUMN status TYPE varchar(255) USING status::varchar"
                );
                DB::statement(
                    "ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'pending'"
                );
            } else {
                Schema::table('orders', function (Blueprint $table) {
                    $table->string('status')->default('pending')->change();
                });
            }
        }

        if (! Schema::hasTable('order_items')) {
            return;
        }

        if (! Schema::hasColumn('order_items', 'pricing_window_id')) {
            Schema::table('order_items', function (Blueprint $table) {
                // pricing_windows.id is a UUID primary key.
                $table->uuid('pricing_window_id')->nullable();
            });
        }

        if (! Schema::hasColumn('order_items', 'pricing_window_reserved')) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->boolean('pricing_window_reserved')->default(false);
            });
        }

        if (Schema::hasTable('pricing_windows') && ! $this->foreignKeyExists()) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->foreign('pricing_window_id')
                    ->references('id')->on('pricing_windows')
                    ->nullOnDelete();
            });
        }

        if (! $this->indexExists()) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->index('pricing_window_id', 'idx_order_items_pricing_window_id');
            });
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable('order_items')) {
            return;
        }

        if ($this->foreignKeyExists()) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->dropForeign(['pricing_window_id']);
            });
        }

        if ($this->indexExists()) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->dropIndex('idx_order_items_pricing_window_id');
            });
        }

        if (Schema::hasColumn('order_items', 'pricing_window_id')) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->dropColumn('pricing_window_id');
            });
        }

        if (Schema::hasColumn('order_items', 'pricing_window_reserved')) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->dropColumn('pricing_window_reserved');
            });
        }
    }

    private function foreignKeyExists(): bool
    {
        return collect(Schema::getForeignKeys('order_items'))
            ->contains(fn ($fk) => ($fk['name'] ?? null) === 'order_items_pricing_window_id_foreign'
                || in_array('pricing_window_id', $fk['columns'] ?? [], true));
    }

    private function indexExists(): bool
    {
        return collect(Schema::getIndexes('order_items'))
            ->contains(fn ($index) => ($index['name'] ?? null) === 'idx_order_items_pricing_window_id');
    }
};

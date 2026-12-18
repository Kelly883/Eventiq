<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Checkout money-path hardening:
 *
 * 1. order_items.inventory_reserved — whether this line currently holds a
 *    tier-inventory reservation (ticket_tiers.sold_count was atomically
 *    incremented at order creation). Released exactly once when the order
 *    reaches a terminal non-paid state or is fully refunded/charged back,
 *    mirroring pricing_window_reserved. Backfill: lines on completed /
 *    partially-refunded orders that already have issued tickets were
 *    counted in sold_count at fulfilment, so they hold the reservation
 *    (a later full refund must free the inventory). Pending orders were
 *    never counted (legacy behaviour) and completed-without-tickets
 *    orders were never counted either — both stay false; fulfilment
 *    counts them when it issues.
 *
 * 2. Idempotency keys are scoped per user, not globally: the old global
 *    unique indexes on orders.idempotency_key / payments.idempotency_key
 *    made a second user reusing a key (e.g. a client-generated constant)
 *    fail with a 500 and could leak existence across accounts. Replace
 *    with unique(user_id, idempotency_key). Existing data satisfies the
 *    weaker constraint, so no dedupe is needed.
 *
 * Neon pooler lesson (25P02): NO transaction anywhere in this migration.
 * Every statement runs in autocommit, introspection is safe there, a
 * failure surfaces as the root error, and each step is individually
 * guarded so a rerun after a partial apply resumes instead of failing
 * on "already exists". Nothing is caught and swallowed.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        // 0. Unlimited tiers are quantity = null everywhere in code, but
        // the column was created NOT NULL, so creating/checking out an
        // unlimited tier always failed. Make it nullable.
        if (Schema::hasTable('ticket_tiers') && Schema::hasColumn('ticket_tiers', 'quantity')) {
            if (DB::getDriverName() === 'pgsql') {
                DB::statement('ALTER TABLE ticket_tiers ALTER COLUMN quantity DROP NOT NULL');
            } else {
                Schema::table('ticket_tiers', function (Blueprint $table) {
                    $table->unsignedInteger('quantity')->nullable()->change();
                });
            }
        }

        if (Schema::hasTable('order_items')
            && ! Schema::hasColumn('order_items', 'inventory_reserved')) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->boolean('inventory_reserved')->default(false);
            });

            if (Schema::hasTable('orders') && Schema::hasTable('tickets')) {
                DB::statement(
                    "UPDATE order_items SET inventory_reserved = true
                     WHERE order_id IN (
                         SELECT id FROM orders
                         WHERE status IN ('completed', 'partially_refunded')
                     )
                     AND EXISTS (
                         SELECT 1 FROM tickets
                         WHERE tickets.order_id = order_items.order_id
                     )"
                );
            }
        }

        $this->perUserIdempotency('orders', 'orders_idempotency_key_unique', 'orders_user_idempotency_unique');
        $this->perUserIdempotency('payments', 'payments_idempotency_key_unique', 'payments_user_idempotency_unique');
    }

    public function down(): void
    {
        // Restore the global unique indexes only if data still satisfies
        // them; per-user duplicates would make this fail loudly rather
        // than silently dropping rows.
        foreach ([
            ['orders', 'orders_user_idempotency_unique', 'orders_idempotency_key_unique'],
            ['payments', 'payments_user_idempotency_unique', 'payments_idempotency_key_unique'],
        ] as [$table, $perUser, $global]) {
            if (! Schema::hasTable($table) || ! Schema::hasColumn($table, 'idempotency_key')) {
                continue;
            }
            if ($this->indexExists($table, $perUser)) {
                Schema::table($table, fn (Blueprint $t) => $t->dropUnique($perUser));
            }
            if (! $this->indexExists($table, $global)) {
                Schema::table($table, fn (Blueprint $t) => $t->unique('idempotency_key', $global));
            }
        }

        if (Schema::hasTable('order_items')
            && Schema::hasColumn('order_items', 'inventory_reserved')) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->dropColumn('inventory_reserved');
            });
        }
    }

    private function perUserIdempotency(string $table, string $globalIndex, string $perUserIndex): void
    {
        if (! Schema::hasTable($table)
            || ! Schema::hasColumn($table, 'idempotency_key')
            || ! Schema::hasColumn($table, 'user_id')) {
            return;
        }

        if ($this->indexExists($table, $globalIndex)) {
            Schema::table($table, fn (Blueprint $t) => $t->dropUnique($globalIndex));
        }

        if (! $this->indexExists($table, $perUserIndex)) {
            Schema::table($table, fn (Blueprint $t) => $t->unique(
                ['user_id', 'idempotency_key'],
                $perUserIndex
            ));
        }
    }

    private function indexExists(string $table, string $index): bool
    {
        return collect(Schema::getIndexes($table))
            ->contains(fn ($i) => ($i['name'] ?? null) === $index);
    }
};

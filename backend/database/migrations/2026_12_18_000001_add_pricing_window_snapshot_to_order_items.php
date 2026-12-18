<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Snapshot which pricing window priced an order line, and whether that
 * line currently holds a quantity reservation against the window
 * (reserved at order creation, released exactly once on terminal
 * non-paid / full-refund transitions). unit_price already snapshots the
 * charged price; this links the line back to its window so quantity can
 * be released/re-reserved idempotently. Nullable: non-window lines and
 * all pre-existing orders have no window.
 */
return new class extends Migration
{
    public function up(): void
    {
        // orders.status was created as enum(pending, completed, failed,
        // refunded), but the lifecycle also writes expired / abandoned /
        // cancelled / partially_refunded / chargeback (expiry job, webhook
        // failure + refund/chargeback handling, reconciliation) — those
        // transitions fail against the enum check constraint. Widen to a
        // plain string; the set of statuses is enforced in code.
        if (Schema::hasTable('orders') && Schema::hasColumn('orders', 'status')) {
            if (\Illuminate\Support\Facades\DB::getDriverName() === 'pgsql') {
                \Illuminate\Support\Facades\DB::statement(
                    'ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check'
                );
            }
            Schema::table('orders', function (Blueprint $table) {
                $table->string('status')->default('pending')->change();
            });
        }

        if (! Schema::hasTable('order_items')) {
            return;
        }

        Schema::table('order_items', function (Blueprint $table) {
            if (! Schema::hasColumn('order_items', 'pricing_window_id')) {
                // pricing_windows.id is a UUID primary key.
                $table->uuid('pricing_window_id')->nullable();
            }
            if (! Schema::hasColumn('order_items', 'pricing_window_reserved')) {
                $table->boolean('pricing_window_reserved')->default(false);
            }
        });

        if (Schema::hasTable('pricing_windows')) {
            try {
                Schema::table('order_items', function (Blueprint $table) {
                    $table->foreign('pricing_window_id')
                        ->references('id')->on('pricing_windows')
                        ->nullOnDelete();
                });
            } catch (\Throwable) {
                // FK already present (partial prior run); column + index
                // below are what the code depends on.
            }
        }

        try {
            Schema::table('order_items', function (Blueprint $table) {
                $table->index('pricing_window_id', 'idx_order_items_pricing_window_id');
            });
        } catch (\Throwable) {
            // Index already present.
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable('order_items')) {
            return;
        }

        try {
            Schema::table('order_items', function (Blueprint $table) {
                $table->dropForeign(['pricing_window_id']);
            });
        } catch (\Throwable) {
        }

        Schema::table('order_items', function (Blueprint $table) {
            if (Schema::hasColumn('order_items', 'pricing_window_id')) {
                $table->dropColumn('pricing_window_id');
            }
            if (Schema::hasColumn('order_items', 'pricing_window_reserved')) {
                $table->dropColumn('pricing_window_reserved');
            }
        });
    }
};

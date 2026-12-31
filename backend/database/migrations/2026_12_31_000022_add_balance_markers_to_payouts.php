<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    // Autocommit (Neon pooler): a failed statement must not poison
    // a surrounding transaction with SQLSTATE 25P02.
    public $withinTransaction = false;

    /**
     * Admin money audit slice B: settlement creation/cancellation
     * move from DB::transaction + lockForUpdate (25P02 on the Neon
     * pooler) to autocommit conditional claims. The carry-balance
     * delta is applied/reversed as its own statement, so exactly-
     * once needs durable markers:
     *
     * - balance_applied_at: stamped after OrganizerBalance::
     *   adjustExpecting lands during creation. Cancellation only
     *   reverses a delta that was actually applied.
     * - balance_reversed_at: claimed by conditional UPDATE during
     *   cancellation, so a crash/retry of cancel reverses the
     *   delta exactly once.
     *
     * Backfill: every pre-existing non-pending payout was created
     * inside the old transaction, so its delta was applied.
     * Cancelled ones already had it reversed in that transaction.
     * Code guards on Schema::hasColumn, so code and migration can
     * deploy in either order (absent column = legacy behaviour:
     * delta assumed applied, reversal unclaimed).
     */
    public function up(): void
    {
        if (! Schema::hasTable('payouts')) {
            return;
        }

        if (! Schema::hasColumn('payouts', 'balance_applied_at')) {
            Schema::table('payouts', function (Blueprint $table) {
                $table->timestamp('balance_applied_at')->nullable();
            });
        }
        if (! Schema::hasColumn('payouts', 'balance_reversed_at')) {
            Schema::table('payouts', function (Blueprint $table) {
                $table->timestamp('balance_reversed_at')->nullable();
            });
        }

        DB::table('payouts')
            ->where('status', '!=', 'pending')
            ->whereNull('balance_applied_at')
            ->update(['balance_applied_at' => DB::raw('COALESCE(calculated_at, created_at)')]);

        DB::table('payouts')
            ->where('status', 'cancelled')
            ->whereNull('balance_reversed_at')
            ->update(['balance_reversed_at' => DB::raw('COALESCE(cancelled_at, updated_at)')]);
    }

    public function down(): void
    {
        if (! Schema::hasTable('payouts')) {
            return;
        }

        foreach (['balance_applied_at', 'balance_reversed_at'] as $column) {
            if (Schema::hasColumn('payouts', $column)) {
                Schema::table('payouts', function (Blueprint $table) use ($column) {
                    $table->dropColumn($column);
                });
            }
        }
    }
};

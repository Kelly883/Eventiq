<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    // Autocommit (Neon pooler): a failed statement must not poison
    // a surrounding transaction with SQLSTATE 25P02.
    public $withinTransaction = false;

    /**
     * Security audit 2026-12-30 finding #99 residual: re-reserving
     * released pricing-window quantity claimed the boolean
     * pricing_window_reserved flag, but the claim carried no
     * ownership. A run that lost the claim reported success while
     * the winner might still fail and compensate (tickets AND a
     * refund), and compensation flipped the flag unconditionally,
     * so it could release a claim another run had since taken.
     *
     * pricing_window_claim_token identifies the in-flight
     * re-reserve run that owns the claim until it finalizes the
     * whole order; compensation and release are conditional on
     * it. EffectivePricingService falls back to the flag-only
     * protocol while this column is absent, so code and migration
     * can deploy in either order.
     */
    public function up(): void
    {
        if (! Schema::hasTable('order_items')
            || Schema::hasColumn('order_items', 'pricing_window_claim_token')) {
            return;
        }

        Schema::table('order_items', function (Blueprint $table) {
            $table->string('pricing_window_claim_token', 64)->nullable();
        });
    }

    public function down(): void
    {
        if (Schema::hasTable('order_items')
            && Schema::hasColumn('order_items', 'pricing_window_claim_token')) {
            Schema::table('order_items', function (Blueprint $table) {
                $table->dropColumn('pricing_window_claim_token');
            });
        }
    }
};

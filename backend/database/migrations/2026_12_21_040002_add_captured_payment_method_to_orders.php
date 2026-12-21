<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * PRD 270: record which saved payment method a checkout capture
 * produced, so the order payload can honestly report
 * payment_method_saved (capture runs in webhook/reconciliation and
 * can fail silently by design — consent alone is not proof a method
 * was added). Nullable uuid, no FK: payment_methods rows are
 * soft-deletable and the order must outlive them.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('orders') || Schema::hasColumn('orders', 'captured_payment_method_id')) {
            return;
        }

        Schema::table('orders', function (Blueprint $table) {
            $table->uuid('captured_payment_method_id')->nullable();
        });
    }

    public function down(): void
    {
        if (Schema::hasTable('orders') && Schema::hasColumn('orders', 'captured_payment_method_id')) {
            Schema::table('orders', function (Blueprint $table) {
                $table->dropColumn('captured_payment_method_id');
            });
        }
    }
};

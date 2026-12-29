<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public $withinTransaction = false;

    /**
     * TOTP replay protection: the last accepted time-step counter.
     * A code whose counter is <= this value is a replay and is
     * rejected even inside its 30s validity window. Guarded: code
     * checks Schema::hasColumn and falls back to an atomic cache
     * claim until this migration has run.
     */
    public function up(): void
    {
        if (Schema::hasTable('users') && ! Schema::hasColumn('users', 'two_factor_last_counter')) {
            Schema::table('users', function (Blueprint $table) {
                $table->unsignedBigInteger('two_factor_last_counter')->nullable();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('users') && Schema::hasColumn('users', 'two_factor_last_counter')) {
            Schema::table('users', function (Blueprint $table) {
                $table->dropColumn('two_factor_last_counter');
            });
        }
    }
};

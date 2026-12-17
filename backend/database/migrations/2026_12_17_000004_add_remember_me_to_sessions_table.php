<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    // Managed-Postgres pattern used across this codebase: introspection
    // inside the implicit transaction can abort it (SQLSTATE 25P02).
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('sessions') || Schema::hasColumn('sessions', 'rememberMe')) {
            return;
        }

        Schema::table('sessions', function (Blueprint $table) {
            // Existing sessions default to false: unchanged 7-day / 30-min
            // idle behaviour. Only new remember-me logins set this.
            $table->boolean('rememberMe')->default(false);
        });
    }

    public function down(): void
    {
        if (Schema::hasTable('sessions') && Schema::hasColumn('sessions', 'rememberMe')) {
            Schema::table('sessions', function (Blueprint $table) {
                $table->dropColumn('rememberMe');
            });
        }
    }
};

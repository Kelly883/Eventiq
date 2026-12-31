<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * sessions.credential_validated_at (2026-12-30): instant this session
 * last validated the user's current credential (login, or the
 * password change this session itself performed). BearerTokenAuth
 * rejects a session whose createdAt AND credential_validated_at both
 * predate users.password_changed_at. This lets the current session
 * survive its own password change without refreshing createdAt,
 * which anchors the absolute-lifetime cap (Session::recordActivity)
 * and must never move. Nullable: legacy rows fall back to createdAt.
 *
 * Neon pooler lesson (25P02): no transaction; guarded hasColumn so a
 * rerun after a partial apply resumes.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('sessions') && ! Schema::hasColumn('sessions', 'credential_validated_at')) {
            Schema::table('sessions', function (Blueprint $table) {
                $table->timestamp('credential_validated_at')->nullable();
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('sessions') && Schema::hasColumn('sessions', 'credential_validated_at')) {
            Schema::table('sessions', function (Blueprint $table) {
                $table->dropColumn('credential_validated_at');
            });
        }
    }
};

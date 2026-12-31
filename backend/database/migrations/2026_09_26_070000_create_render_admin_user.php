<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

/**
 * NEUTRALIZED (security audit 2026-12-30 #1).
 *
 * This migration originally created a production admin account
 * with a source-code-known password. It must never do that again:
 * fresh databases get NO seeded admin from here — provision the
 * first admin through the admin-setup flow (setup token required)
 * or an operator-run command with an env-supplied one-time secret.
 *
 * Databases that already ran the original version are handled by
 * 2026_12_31_000015, which invalidates the known credential and
 * forces rotation via the forgot-password flow. The credential
 * value is deliberately not reproduced anywhere in this file.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (app()->environment('testing')) {
            return;
        }

        // Keep only the harmless part of the original migration:
        // ensure the admin role exists. No user, no password.
        $adminRoleId = DB::table('roles')->where('name', 'admin')->value('id');

        if (! $adminRoleId) {
            DB::table('roles')->insert([
                'name' => 'admin',
                'description' => 'Administrator',
                'isSystemRole' => true,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        }
    }

    public function down(): void
    {
        // Never delete an account on rollback: the seeded account
        // (where it exists) is the owner's, rotated by 2026_12_31_000015.
    }
};

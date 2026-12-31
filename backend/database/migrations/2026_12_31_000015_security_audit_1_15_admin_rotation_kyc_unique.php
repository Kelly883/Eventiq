<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Security audit 2026-12-30 findings #1 and #8.
 *
 * #1: the 2026_09_26 render-admin migration created an admin with a
 * source-code-known password (value never reproduced here). Editing
 * that migration does not help databases that already ran it, and
 * must_change_password alone would let anyone holding the known
 * password log in and choose the replacement. So this migration
 * invalidates the credential outright: random unknown password
 * hash, must_change_password, password_changed_at stamped (kills
 * PATs via the BearerTokenAuth freshness check), custom sessions
 * revoked, PATs deleted. The owner regains access through the
 * forgot-password email flow, then sets a fresh password.
 *
 * #8: partial unique indexes make the verified identity_hash /
 * cac_hash claim atomic; concurrent duplicate BVN/NIN/CAC
 * submissions can no longer both verify. Pre-existing duplicates
 * are demoted to manual_review first (earliest verified row wins)
 * so index creation cannot fail on production data.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $this->rotateSeededAdmin();
        $this->dedupeVerified('identity_hash', 'kyc_status');
        $this->dedupeVerified('cac_hash', 'kyb_status');
        $this->createPartialUniqueIndex(
            'organizers_verified_identity_hash_unique',
            'identity_hash',
            "kyc_status = 'verified'"
        );
        $this->createPartialUniqueIndex(
            'organizers_verified_cac_hash_unique',
            'cac_hash',
            "kyb_status = 'verified'"
        );
    }

    public function down(): void
    {
        // Credential rotation and duplicate demotion are deliberately
        // irreversible; only the indexes roll back.
        if (in_array(DB::getDriverName(), ['pgsql', 'sqlite'], true)) {
            DB::statement('DROP INDEX IF EXISTS organizers_verified_identity_hash_unique');
            DB::statement('DROP INDEX IF EXISTS organizers_verified_cac_hash_unique');
        }
    }

    private function rotateSeededAdmin(): void
    {
        if (! Schema::hasTable('users')) {
            return;
        }

        // Case-insensitive: a case variant of the seeded address
        // must not slip past rotation (partial #1 robustness).
        // The repeatable operator path for databases that already
        // ran this migration is security:rotate-seeded-admin.
        $user = DB::table('users')
            ->whereRaw('LOWER(email) = ?', ['keltech2025@gmail.com'])
            ->first(['id']);
        if (! $user) {
            return;
        }

        $updates = [
            // Random, unknown to anyone: the known credential dies here.
            'passwordHash' => Hash::make(Str::random(64)),
            'updated_at' => now(),
        ];
        if (Schema::hasColumn('users', 'must_change_password')) {
            $updates['must_change_password'] = true;
        }
        if (Schema::hasColumn('users', 'password_changed_at')) {
            $updates['password_changed_at'] = now();
        }
        DB::table('users')->where('id', $user->id)->update($updates);

        if (Schema::hasTable('sessions') && Schema::hasColumn('sessions', 'revokedAt')) {
            DB::table('sessions')
                ->where('userId', $user->id)
                ->whereNull('revokedAt')
                ->update(['revokedAt' => now()]);
        }
        if (Schema::hasTable('password_reset_tokens')) {
            // Outstanding reset links for the seeded address die
            // with the credential; owner requests a fresh one.
            DB::table('password_reset_tokens')
                ->where('userId', $user->id)->delete();
        }
        if (Schema::hasTable('personal_access_tokens')) {
            DB::table('personal_access_tokens')
                ->whereIn('tokenable_type', [\App\Models\User::class, 'user'])
                ->where('tokenable_id', $user->id)
                ->delete();
        }
    }

    /** Demote all but the earliest verified row per hash. */
    private function dedupeVerified(string $hashColumn, string $statusColumn): void
    {
        if (! Schema::hasTable('organizers')
            || ! Schema::hasColumn('organizers', $hashColumn)
            || ! Schema::hasColumn('organizers', $statusColumn)) {
            return;
        }

        $rows = DB::table('organizers')
            ->where($statusColumn, 'verified')
            ->whereNotNull($hashColumn)
            ->orderBy('created_at')
            ->orderBy('id')
            ->get(['id', $hashColumn]);

        $seen = [];
        foreach ($rows as $row) {
            $hash = (string) $row->{$hashColumn};
            if (isset($seen[$hash])) {
                DB::table('organizers')->where('id', $row->id)
                    ->update([$statusColumn => 'manual_review', 'updated_at' => now()]);
            } else {
                $seen[$hash] = true;
            }
        }
    }

    private function createPartialUniqueIndex(string $name, string $column, string $where): void
    {
        if (! Schema::hasTable('organizers') || ! Schema::hasColumn('organizers', $column)) {
            return;
        }
        // Partial indexes: PostgreSQL (prod) and SQLite (tests).
        // Other drivers keep the service-level duplicate check.
        if (! in_array(DB::getDriverName(), ['pgsql', 'sqlite'], true)) {
            return;
        }

        DB::statement(
            "CREATE UNIQUE INDEX IF NOT EXISTS {$name} ON organizers ({$column}) WHERE {$where} AND {$column} IS NOT NULL"
        );
    }
};

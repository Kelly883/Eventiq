<?php

namespace App\Console\Commands;

use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Audit 2026-12-30 #1/#28 operator path.
 *
 * Migration 2026_12_31_000015 rotates the migration-seeded admin
 * credential, but a migration is a one-shot: it cannot report who
 * currently holds superadmin on a live database, it matched the
 * seeded email case-sensitively, and databases that already ran it
 * get no second chance if the account was renamed/case-varied.
 * This command is the repeatable, inspectable version:
 *
 *   php artisan security:rotate-seeded-admin            (report only)
 *   php artisan security:rotate-seeded-admin --apply    (rotate+revoke)
 *   php artisan security:rotate-seeded-admin --apply --demote-seeded-superadmin
 *
 * Dry-run is the default and writes nothing. --apply sets a random
 * unknown password, must_change_password, stamps
 * password_changed_at, revokes custom sessions, deletes Sanctum
 * PATs and any outstanding password-reset tokens for the account.
 * The owner regains access via the forgot-password flow.
 *
 * --demote-seeded-superadmin additionally strips superadmin from
 * the seeded account, but refuses (writing nothing at all) when it
 * is the only active superadmin: promote a second, owner-controlled
 * superadmin first so the platform is never left without one.
 */
class RotateSeededAdmin extends Command
{
    protected $signature = 'security:rotate-seeded-admin
        {--email=keltech2025@gmail.com : Seeded admin email to inspect/rotate}
        {--apply : Actually rotate the credential and revoke sessions/tokens (default: report only)}
        {--demote-seeded-superadmin : With --apply, also strip superadmin from the seeded account (refused if it is the only active superadmin)}';

    protected $description = 'Report/rotate the migration-seeded admin credential and list live superadmin holders (audit #1/#28).';

    public function handle(): int
    {
        $email = mb_strtolower(trim((string) $this->option('email')));
        $apply = (bool) $this->option('apply');
        $demote = (bool) $this->option('demote-seeded-superadmin');

        if ($demote && ! $apply) {
            $this->error('--demote-seeded-superadmin requires --apply.');

            return self::FAILURE;
        }
        if (! Schema::hasTable('users')) {
            $this->error('users table does not exist.');

            return self::FAILURE;
        }

        // Case-insensitive: the seeded row may carry a case variant
        // the original rotation migration's exact match missed.
        $seeded = DB::table('users')
            ->whereRaw('LOWER(email) = ?', [$email])
            ->get(['id', 'email', 'role', 'status', 'must_change_password', 'password_changed_at']);
        $holders = $this->superadminHolders();

        $this->line('Superadmin holders ('.count($holders).'):');
        foreach ($holders as $holder) {
            $this->line("  - {$holder->id} {$holder->email} status=".($holder->status ?? '?'));
        }
        if ($seeded->isEmpty()) {
            $this->warn("No user with email {$email} (case-insensitive). Nothing to rotate.");

            return self::SUCCESS;
        }
        foreach ($seeded as $user) {
            $sessions = Schema::hasTable('sessions')
                ? DB::table('sessions')->where('userId', $user->id)->whereNull('revokedAt')->count() : 0;
            $pats = Schema::hasTable('personal_access_tokens')
                ? DB::table('personal_access_tokens')
                    ->whereIn('tokenable_type', [User::class, 'user'])
                    ->where('tokenable_id', $user->id)->count() : 0;
            $this->line("Seeded account {$user->id} {$user->email} role={$user->role} status={$user->status}"
                .' must_change_password='.($user->must_change_password ? 'yes' : 'no')
                .' password_changed_at='.($user->password_changed_at ?? 'never')
                ." active_sessions={$sessions} pats={$pats}");
        }

        $seededIds = $seeded->pluck('id')->map(fn ($id) => (string) $id)->all();
        $seededIsSuper = collect($holders)->contains(fn ($h) => in_array((string) $h->id, $seededIds, true));
        $otherActiveSuper = collect($holders)->contains(
            fn ($h) => ! in_array((string) $h->id, $seededIds, true) && ($h->status ?? null) === 'active'
        );
        if ($demote && $seededIsSuper && ! $otherActiveSuper) {
            $this->error('Refusing: the seeded account is the only active superadmin. '
                .'Promote a second owner-controlled superadmin first, then re-run. Nothing was written.');

            return self::FAILURE;
        }

        if (! $apply) {
            $this->info('Dry run: nothing written. Re-run with --apply to rotate the credential and revoke sessions/tokens.');

            return self::SUCCESS;
        }

        foreach ($seeded as $user) {
            $updates = [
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
                DB::table('sessions')->where('userId', $user->id)
                    ->whereNull('revokedAt')->update(['revokedAt' => now()]);
            }
            if (Schema::hasTable('personal_access_tokens')) {
                DB::table('personal_access_tokens')
                    ->whereIn('tokenable_type', [User::class, 'user'])
                    ->where('tokenable_id', $user->id)->delete();
            }
        }
        // Outstanding reset links for the seeded address die too;
        // the owner requests a fresh one after rotation.
        if (Schema::hasTable('password_reset_tokens') && $seededIds) {
            DB::table('password_reset_tokens')->whereIn('userId', $seededIds)->delete();
        }
        $this->info('Seeded credential rotated; sessions/PATs/reset tokens revoked. '
            .'Owner regains access via forgot-password.');

        if ($demote && $seededIsSuper) {
            $superRoleIds = DB::table('roles')
                ->whereIn('name', User::SUPERADMIN_ROLE_NAMES)->pluck('id')->all();
            if ($superRoleIds && Schema::hasTable('role_user')) {
                DB::table('role_user')->whereIn('user_id', $seededIds)
                    ->whereIn('role_id', $superRoleIds)->delete();
            }
            $adminRoleId = DB::table('roles')->where('name', 'admin')->value('id');
            if (! $adminRoleId && Schema::hasTable('roles')) {
                // Demotion must land somewhere: a dangling superadmin
                // role_id would keep isSuperAdmin() true.
                $adminRoleId = DB::table('roles')->insertGetId([
                    'name' => 'admin', 'description' => 'Administrator',
                    'isSystemRole' => true,
                    'created_at' => now(), 'updated_at' => now(),
                ]);
            }
            foreach ($seeded as $user) {
                $updates = [];
                if (in_array($user->role, User::SUPERADMIN_ROLE_NAMES, true)) {
                    $updates['role'] = 'admin';
                }
                if ($adminRoleId && Schema::hasColumn('users', 'role_id')
                    && in_array((string) DB::table('users')->where('id', $user->id)->value('role_id'),
                        array_map('strval', $superRoleIds), true)) {
                    $updates['role_id'] = $adminRoleId;
                }
                if ($updates) {
                    DB::table('users')->where('id', $user->id)->update($updates);
                }
            }
            $this->info('Seeded account demoted from superadmin to admin.');
        }

        return self::SUCCESS;
    }

    /** @return array<int,object> users holding superadmin via role, role_id or pivot */
    private function superadminHolders(): array
    {
        $names = User::SUPERADMIN_ROLE_NAMES;
        $query = DB::table('users')->whereIn('role', $names);
        if (Schema::hasTable('roles') && Schema::hasColumn('users', 'role_id')) {
            $query->orWhereIn('role_id', DB::table('roles')->whereIn('name', $names)->select('id'));
        }
        if (Schema::hasTable('roles') && Schema::hasTable('role_user')) {
            $query->orWhereIn('id', DB::table('role_user')
                ->join('roles', 'roles.id', '=', 'role_user.role_id')
                ->whereIn('roles.name', $names)->select('role_user.user_id'));
        }

        return $query->distinct()->get(['id', 'email', 'status'])->all();
    }
}

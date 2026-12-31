<?php

namespace App\Console\Commands;

use App\Models\Role;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Hash;

class CreateAdminUser extends Command
{
    // Audit 2026-12-30 #30: the password is never an argv
    // argument (visible in the process list and shell history).
    // It is read from a hidden prompt, or from stdin with
    // --password-stdin for scripted provisioning
    // (printf %s "$PW" | php artisan admin:create Name a@b.c --password-stdin).
    protected $signature = 'admin:create
                            {name : Admin name}
                            {email : Admin email}
                            {--password-stdin : Read the admin password from stdin instead of prompting}';

    protected $description = 'Create an admin user and output a bearer <redacted>';

    public function handle(): int
    {
        $name = $this->argument('name');
        $email = $this->argument('email');

        $existing = User::whereRaw('LOWER(email) = ?', [mb_strtolower(trim((string) $email))])->first();

        // Fail closed: never silently reactivate a deleted account.
        // Deletion anonymizes the row; resurrecting it via this
        // command would undo that without any audit trail. An
        // operator who really wants the address back must restore
        // it deliberately (or use a different email).
        if ($existing && ($existing->status ?? null) === 'deleted') {
            $this->error('Refusing to reactivate a deleted account: ' . $email);
            $this->line('Restore the account deliberately first, or use a different email.');

            return self::FAILURE;
        }

        $password = $this->readPassword();
        if ($password === null) {
            return self::FAILURE;
        }

        // CLI operator is root-trusted: create a superadmin so the
        // platform always has an account that can grant admin.
        $superAdminRole = Role::ensureByName('superadmin', 'Super Administrator');
        $adminRole = Role::ensureByName('admin', 'Administrator');

        $user = User::unguarded(fn () => User::updateOrCreate(
            ['email' => $existing?->email ?? $email],
            [
                'name' => $name,
                'passwordHash' => Hash::make($password),
                // Stamp the rotation: BearerTokenAuth rejects PATs
                // and sessions predating password_changed_at, so
                // even a missed revocation below cannot leave an
                // old credential alive.
                'password_changed_at' => now(),
                'role' => 'admin',
                'role_id' => $adminRole->id,
                'emailVerified' => true,
                'email_verified_at' => now(),
                'status' => 'active',
            ]
        ));

        $user->roles()->syncWithoutDetaching([$adminRole->id, $superAdminRole->id]);

        // Revoke every existing session + PAT BEFORE issuing the new
        // token: resetting an admin's password via CLI must kill
        // credentials issued under the old password.
        $user->revokeAllCredentials();

        $token = $user->createToken('admin-cli')->plainTextToken;

        $this->info('Admin user created/updated successfully.');
        $this->line('Email: ' . $email);
        $this->line('Bearer <redacted>: ' . $token);

        return self::SUCCESS;
    }

    private function readPassword(): ?string
    {
        if ($this->option('password-stdin')) {
            $password = stream_get_contents(STDIN);
            $password = $password === false ? '' : rtrim($password, "\r\n");
        } else {
            $password = (string) $this->secret('Admin password');
            $confirmation = (string) $this->secret('Confirm admin password');
            if (! hash_equals($password, $confirmation)) {
                $this->error('Password confirmation does not match.');

                return null;
            }
        }

        // Same bounds as admin-setup: min 8, max 72 (bcrypt
        // truncates beyond 72 bytes).
        if (strlen($password) < 8 || strlen($password) > 72) {
            $this->error('Admin password must be between 8 and 72 characters.');

            return null;
        }

        return $password;
    }
}

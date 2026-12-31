<?php

namespace App\Console\Commands;

use App\Models\Role;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Hash;

class CreateAdminUser extends Command
{
    protected $signature = 'admin:create
                            {name : Admin name}
                            {email : Admin email}
                            {password : Admin password}';

    protected $description = 'Create an admin user and output a bearer <redacted>';

    public function handle(): int
    {
        $name = $this->argument('name');
        $email = $this->argument('email');
        $password = $this->argument('password');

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
}

<?php

namespace Tests\Feature;

use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Tests\TestCase;

class AdminSetupTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        // Audit 2026-12-30 #19: bootstrap is fail-closed without a
        // configured setup token in every environment, so the
        // suite configures one and presents it by default. Tests
        // for the gate itself override the config/header.
        config(['setup.setup_token' => 'suite-setup-token']);
        $this->withHeader('X-Admin-Setup-Token', 'suite-setup-token');
    }

    public function test_admin_setup_creates_first_admin_when_none_exists(): void
    {
        $response = $this->postJson('/api/auth/admin-setup', [
            'name' => 'Platform Admin',
            'email' => 'admin@eventiq.test',
            'password' => 'SecurePass123!',
            'password_confirmation' => 'SecurePass123!',
        ]);

        $response->assertStatus(201)
            ->assertJsonPath('message', 'Administrator account created successfully. You may now sign in.')
            ->assertJsonPath('user.name', 'Platform Admin')
            ->assertJsonPath('user.email', 'admin@eventiq.test')
            ->assertJsonPath('user.role', 'admin');

        $this->assertDatabaseHas('users', [
            'email' => 'admin@eventiq.test',
            'role' => 'admin',
        ]);

        $adminRole = Role::where('name', 'admin')->first();
        $this->assertNotNull($adminRole);

        $user = User::where('email', 'admin@eventiq.test')->first();
        $this->assertTrue($user->hasRole('admin'));
    }

    public function test_admin_setup_returns_404_when_admin_already_exists(): void
    {
        $adminRole = Role::firstOrCreate(
            ['name' => 'admin'],
            ['description' => 'Administrator', 'isSystemRole' => true]
        );

        User::unguarded(fn () => User::create([
            'name' => 'Existing Admin',
            'email' => 'existing@eventiq.test',
            'passwordHash' => bcrypt('password'),
            'role' => 'admin',
            'emailVerified' => true,
            'status' => 'active',
        ]));

        $response = $this->postJson('/api/auth/admin-setup', [
            'name' => 'Second Admin',
            'email' => 'second@eventiq.test',
            'password' => 'SecurePass123!',
            'password_confirmation' => 'SecurePass123!',
        ]);

        $response->assertStatus(404)
            ->assertJsonPath('message', 'Maximum administrator accounts reached. The platform allows a maximum of 1 administrator accounts.');

        $this->assertDatabaseMissing('users', [
            'email' => 'second@eventiq.test',
        ]);
    }

    public function test_admin_setup_validates_required_fields(): void
    {
        $response = $this->postJson('/api/auth/admin-setup', []);

        $response->assertStatus(422)
            ->assertJsonPath('errors.name.0', 'The name field is required.')
            ->assertJsonPath('errors.email.0', 'The email field is required.')
            ->assertJsonPath('errors.password.0', 'The password field is required.');
    }

    public function test_admin_setup_rejects_short_password(): void
    {
        $response = $this->postJson('/api/auth/admin-setup', [
            'name' => 'Admin',
            'email' => 'admin@eventiq.test',
            'password' => 'short',
            'password_confirmation' => 'short',
        ]);

        $response->assertStatus(422)
            ->assertJsonPath('errors.password.0', 'The password field must be at least 8 characters.');
    }

    public function test_admin_setup_rejects_password_mismatch(): void
    {
        $response = $this->postJson('/api/auth/admin-setup', [
            'name' => 'Admin',
            'email' => 'admin@eventiq.test',
            'password' => 'SecurePass123!',
            'password_confirmation' => 'DifferentPass123!',
        ]);

        $response->assertStatus(422)
            ->assertJsonPath('errors.password_confirmation.0', 'The password confirmation does not match.');
    }

    public function test_admin_setup_rejects_duplicate_email(): void
    {
        User::unguarded(fn () => User::create([
            'name' => 'Existing User',
            'email' => 'existing@eventiq.test',
            'passwordHash' => bcrypt('password'),
            'role' => 'attendee',
        ]));

        $response = $this->postJson('/api/auth/admin-setup', [
            'name' => 'Admin',
            'email' => 'existing@eventiq.test',
            'password' => 'SecurePass123!',
            'password_confirmation' => 'SecurePass123!',
        ]);

        $response->assertStatus(422)
            ->assertJsonPath('errors.email.0', 'The email has already been taken.');
    }

    public function test_admin_setup_get_endpoint_returns_required_true_when_no_admin(): void
    {
        $response = $this->getJson('/api/auth/admin-setup');

        $response->assertStatus(200)
            ->assertJsonPath('required', true);
    }

    public function test_admin_setup_get_endpoint_returns_required_false_when_admin_exists(): void
    {
        $adminRole = Role::firstOrCreate(
            ['name' => 'admin'],
            ['description' => 'Administrator', 'isSystemRole' => true]
        );

        User::unguarded(fn () => User::create([
            'name' => 'Admin',
            'email' => 'admin@eventiq.test',
            'passwordHash' => bcrypt('password'),
            'role' => 'admin',
        ]));

        $response = $this->getJson('/api/auth/admin-setup');

        $response->assertStatus(200)
            ->assertJsonPath('required', false);
    }

    public function test_admin_setup_is_rate_limited(): void
    {
        $limiterKey = 'admin-setup:127.0.0.1';

        for ($i = 0; $i < 5; $i++) {
            $this->postJson('/api/auth/admin-setup', [
                'name' => 'Admin',
                'email' => "admin{$i}@eventiq.test",
                'password' => 'SecurePass123!',
                'password_confirmation' => 'SecurePass123!',
            ]);
        }

        $response = $this->postJson('/api/auth/admin-setup', [
            'name' => 'Admin',
            'email' => 'admin6@eventiq.test',
            'password' => 'SecurePass123!',
            'password_confirmation' => 'SecurePass123!',
        ]);

        $response->assertStatus(429);
    }

    private function payload(string $email = 'new-admin@eventiq.test'): array
    {
        return [
            'name' => 'New Admin',
            'email' => $email,
            'password' => 'SecurePass123!',
            'password_confirmation' => 'SecurePass123!',
        ];
    }

    private function makeUserWithRoleColumn(string $role, string $email): User
    {
        return User::unguarded(fn () => User::create([
            'name' => 'Existing',
            'email' => $email,
            'passwordHash' => bcrypt('password'),
            'role' => $role,
            'emailVerified' => true,
            'status' => 'active',
        ]));
    }

    /** @dataProvider superadminRoleColumnProvider */
    public function test_superadmin_role_column_variants_block_setup(string $role): void
    {
        $this->makeUserWithRoleColumn($role, 'existing@eventiq.test');

        $this->getJson('/api/auth/admin-setup')
            ->assertOk()
            ->assertExactJson(['required' => false]);
        $this->postJson('/api/auth/admin-setup', $this->payload())->assertNotFound();
        $this->assertDatabaseMissing('users', ['email' => 'new-admin@eventiq.test']);
    }

    public static function superadminRoleColumnProvider(): array
    {
        return [['superadmin'], ['super_admin'], ['super-admin']];
    }

    public function test_superadmin_pivot_and_role_id_variants_block_setup(): void
    {
        $role = Role::firstOrCreate(['name' => 'super-admin'], ['description' => 'Super', 'isSystemRole' => true]);
        $pivotUser = $this->makeUserWithRoleColumn('attendee', 'pivot@eventiq.test');
        $pivotUser->roles()->syncWithoutDetaching([$role->id]);

        $this->postJson('/api/auth/admin-setup', $this->payload())->assertNotFound();
        $this->assertDatabaseMissing('users', ['email' => 'new-admin@eventiq.test']);
    }

    public function test_superadmin_role_id_blocks_setup(): void
    {
        $role = Role::firstOrCreate(['name' => 'superadmin'], ['description' => 'Super', 'isSystemRole' => true]);
        $user = $this->makeUserWithRoleColumn('attendee', 'roleid@eventiq.test');
        $user->forceFill(['role_id' => $role->id])->save();

        $this->getJson('/api/auth/admin-setup')->assertExactJson(['required' => false]);
        $this->postJson('/api/auth/admin-setup', $this->payload())->assertNotFound();
    }

    public function test_get_setup_is_minimized_to_required_only(): void
    {
        $this->getJson('/api/auth/admin-setup')
            ->assertOk()
            ->assertExactJson(['required' => true]);
    }

    public function test_get_setup_is_throttled(): void
    {
        for ($i = 0; $i < 20; $i++) {
            $this->getJson('/api/auth/admin-setup')->assertOk();
        }
        $this->getJson('/api/auth/admin-setup')->assertStatus(429);
    }

    public function test_admin_limit_config_is_honoured(): void
    {
        config(['setup.admin_limit' => 2]);
        $this->makeUserWithRoleColumn('admin', 'one@eventiq.test');

        $this->getJson('/api/auth/admin-setup')->assertExactJson(['required' => true]);
        $this->postJson('/api/auth/admin-setup', $this->payload('two@eventiq.test'))->assertCreated();
        $this->postJson('/api/auth/admin-setup', $this->payload('three@eventiq.test'))->assertNotFound();
        $this->assertDatabaseMissing('users', ['email' => 'three@eventiq.test']);
    }

    public function test_setup_token_gate_when_configured(): void
    {
        config(['setup.setup_token' => 'test-setup-token-value']);

        $this->postJson('/api/auth/admin-setup', $this->payload())->assertNotFound();
        $this->withHeaders(['X-Admin-Setup-Token' => 'wrong'])
            ->postJson('/api/auth/admin-setup', $this->payload())->assertNotFound();
        $this->assertDatabaseMissing('users', ['email' => 'new-admin@eventiq.test']);

        $this->withHeaders(['X-Admin-Setup-Token' => 'test-setup-token-value'])
            ->postJson('/api/auth/admin-setup', $this->payload())->assertCreated();
    }

    public function test_setup_token_accepted_in_body(): void
    {
        config(['setup.setup_token' => 'body-token-value']);
        $this->defaultHeaders = [];

        $this->postJson('/api/auth/admin-setup', $this->payload() + ['setup_token' => 'body-token-value'])
            ->assertCreated();
    }

    public function test_setup_is_blocked_while_bootstrap_lock_held(): void
    {
        $lock = Cache::lock('admin-setup:bootstrap', 10);
        $this->assertTrue($lock->acquire());
        try {
            $this->postJson('/api/auth/admin-setup', $this->payload())->assertStatus(429);
            $this->assertDatabaseMissing('users', ['email' => 'new-admin@eventiq.test']);
        } finally {
            $lock->release();
        }
    }
}

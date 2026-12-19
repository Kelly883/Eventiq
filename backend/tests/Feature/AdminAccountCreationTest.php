<?php

namespace Tests\Feature;

use App\Features\Compliance\Models\AuditLog;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class AdminAccountCreationTest extends TestCase
{
    use RefreshDatabase;

    private function makeAdmin(): User
    {
        $role = Role::firstOrCreate(
            ['name' => 'admin'],
            ['description' => 'Administrator', 'isSystemRole' => true]
        );
        $user = User::factory()->create(['role' => 'admin', 'status' => 'active']);
        $user->roles()->sync([$role->id]);

        return $user;
    }

    private function makeSuperAdmin(): User
    {
        $role = Role::firstOrCreate(
            ['name' => 'superadmin'],
            ['description' => 'Super Administrator', 'isSystemRole' => true]
        );
        $user = User::factory()->create(['role' => 'superadmin', 'status' => 'active']);
        $user->roles()->sync([$role->id]);

        return $user;
    }

    public function test_admin_can_create_multiple_additional_admin_accounts(): void
    {
        // Maker-checker: a superadmin requests, a second superadmin
        // approves; the creator-set password must be rotated.
        $maker = $this->makeSuperAdmin();
        $checker = $this->makeSuperAdmin();

        foreach (['first', 'second'] as $name) {
            Sanctum::actingAs($maker);
            $response = $this->postJson('/api/admin/users/admin-accounts', [
                'name' => ucfirst($name) . ' New Admin',
                'email' => "{$name}.admin@example.test",
                'password' => 'SecurePassword123!',
                'password_confirmation' => 'SecurePassword123!',
            ]);

            $response->assertStatus(202)
                ->assertJsonPath('requires_second_approval', true)
                ->assertJsonPath('user.role', 'admin')
                ->assertJsonMissingPath('user.password');
            $this->assertNull(User::where('email', "{$name}.admin@example.test")->first());

            // Maker cannot approve their own request.
            $approvalId = $response->json('approval.id');
            $this->postJson("/api/admin/approvals/{$approvalId}/approve")->assertForbidden();

            Sanctum::actingAs($checker);
            $this->postJson("/api/admin/approvals/{$approvalId}/approve")->assertOk();

            $newAdmin = User::where('email', "{$name}.admin@example.test")->firstOrFail();
            $this->assertTrue($newAdmin->hasRole('admin'));
            $this->assertFalse($newAdmin->isSuperAdmin());
            $this->assertSame('active', $newAdmin->status);
            $this->assertTrue((bool) $newAdmin->must_change_password);
            $this->assertTrue(Hash::check('SecurePassword123!', $newAdmin->passwordHash));
        }

        $this->assertSame(2, AuditLog::where('action', 'admin_account_created')->count());

        $this->postJson('/api/auth/login', [
            'email' => 'first.admin@example.test',
            'password' => 'SecurePassword123!',
        ])->assertOk()
            ->assertJsonPath('user.role', 'admin')
            ->assertJsonPath('must_change_password', true);
    }

    public function test_plain_admin_cannot_create_admin_accounts(): void
    {
        Sanctum::actingAs($this->makeAdmin());

        $this->postJson('/api/admin/users/admin-accounts', [
            'name' => 'New Admin',
            'email' => 'new.admin@example.test',
            'password' => 'SecurePassword123!',
            'password_confirmation' => 'SecurePassword123!',
        ])->assertForbidden();
    }

    public function test_admin_account_creation_requires_authentication(): void
    {
        $this->postJson('/api/admin/users/admin-accounts', [
            'name' => 'New Admin',
            'email' => 'new.admin@example.test',
            'password' => 'SecurePassword123!',
            'password_confirmation' => 'SecurePassword123!',
        ])->assertUnauthorized();
    }

    public function test_admin_account_creation_requires_admin_role(): void
    {
        $user = User::factory()->create();
        Sanctum::actingAs($user);

        $this->postJson('/api/admin/users/admin-accounts', [
            'name' => 'New Admin',
            'email' => 'new.admin@example.test',
            'password' => 'SecurePassword123!',
            'password_confirmation' => 'SecurePassword123!',
        ])->assertForbidden();
    }

    public function test_admin_account_creation_validates_fields_and_duplicate_email(): void
    {
        Sanctum::actingAs($this->makeSuperAdmin());

        $this->postJson('/api/admin/users/admin-accounts', [])
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['name', 'email', 'password']);

        User::factory()->create(['email' => 'existing@example.test']);

        $this->postJson('/api/admin/users/admin-accounts', [
            'name' => 'New Admin',
            'email' => 'existing@example.test',
            'password' => 'SecurePassword123!',
            'password_confirmation' => 'SecurePassword123!',
        ])->assertUnprocessable()
            ->assertJsonValidationErrors(['email']);
    }
}

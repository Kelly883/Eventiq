<?php

namespace Tests\Feature;

use App\Models\AdminRoleRequest;
use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Regression tests for the admin-endpoint audit gaps: list filters +
 * permission list, self-demote, high-risk policy, 429, session
 * revocation, duplicate-ID dedupe, role-request reject/deleted target.
 */
class AdminEndpointGapsTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;
    private User $superAdmin;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'superadmin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        $this->admin = $this->makeUser('admin');
        $this->superAdmin = $this->makeUser('superadmin');
    }

    private function makeUser(string $role, array $attrs = []): User
    {
        $user = User::factory()->create(array_merge([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ], $attrs));
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user;
    }

    private function as(User $user)
    {
        return $this->actingAs($user, 'sanctum');
    }

    public function test_users_list_role_search_filters_and_permission_list(): void
    {
        $organizer = $this->makeUser('organizer', ['name' => 'Ada Organizer', 'email' => 'ada-org@example.com']);
        $this->makeUser('attendee', ['name' => 'Bob Attendee', 'email' => 'bob@example.com']);
        $perm = Permission::create(['name' => 'events.create', 'riskLevel' => 'low']);
        $organizer->permissions()->attach($perm->id);

        $res = $this->as($this->admin)->getJson('/api/admin/users/list?role=organizer&search=ada-org');
        $res->assertOk()->assertJsonPath('total', 1);
        $row = $res->json('users.0');
        $this->assertSame($organizer->id, $row['id']);
        $this->assertSame('organizer', $row['role']['name']);
        $this->assertSame(1, $row['permissionCount']);
        $this->assertSame('events.create', $row['permissions'][0]['name']);
        $this->assertSame('low', $row['permissions'][0]['riskLevel']);

        // Search that matches nobody, and non-admin rejection.
        $this->as($this->admin)->getJson('/api/admin/users/list?search=no-such-person-xyz')
            ->assertOk()->assertJsonPath('total', 0);
        $this->as($organizer)->getJson('/api/admin/users/list')->assertForbidden();
    }

    public function test_self_demote_and_self_role_change_are_403(): void
    {
        $attendeeRole = Role::where('name', 'attendee')->value('id');
        $this->as($this->admin)->postJson('/api/admin/roles/assign', [
            'userIds' => [$this->admin->id],
            'roleId' => $attendeeRole,
        ])->assertForbidden();
        $this->assertTrue($this->admin->fresh()->isAdmin());
    }

    public function test_high_risk_grant_policy_superadmin_confirm_and_reason(): void
    {
        $target = $this->makeUser('attendee');
        $perm = Permission::create(['name' => 'payments.refund', 'riskLevel' => 'high']);
        $payload = [
            'userId' => $target->id,
            'permissionIds' => [$perm->id],
            'action' => 'grant',
            'confirmHighRisk' => true,
            'reason' => 'refund desk duty',
        ];

        // Plain admin cannot grant high-risk even with confirm+reason.
        $this->as($this->admin)->postJson('/api/admin/permissions/update', $payload)->assertForbidden();

        // Superadmin without reason -> 400; without confirm -> 400.
        $noReason = $payload;
        unset($noReason['reason']);
        $this->as($this->superAdmin)->postJson('/api/admin/permissions/update', $noReason)
            ->assertStatus(400)->assertJsonPath('reasonRequired', true);
        $noConfirm = $payload;
        $noConfirm['confirmHighRisk'] = false;
        $this->as($this->superAdmin)->postJson('/api/admin/permissions/update', $noConfirm)->assertStatus(400);

        // Superadmin + confirm + reason succeeds and is audited.
        $this->as($this->superAdmin)->postJson('/api/admin/permissions/update', $payload)->assertOk();
        // users.permissions JSON column shadows the relation property
        // when not eager-loaded, so query the relation explicitly.
        $this->assertTrue($target->fresh()->permissions()->where('name', 'payments.refund')->exists());
        $this->assertDatabaseHas('audit_logs', ['action' => 'permission_granted', 'target_id' => $target->id]);

        // Duplicate permission IDs are deduped, not a misleading 404.
        $dup = $payload;
        $dup['permissionIds'] = [$perm->id, $perm->id];
        $this->as($this->superAdmin)->postJson('/api/admin/permissions/update', $dup)->assertOk();
    }

    public function test_users_list_rate_limit_429_after_ten(): void
    {
        for ($i = 0; $i < 10; $i++) {
            $this->as($this->admin)->getJson('/api/admin/users/list')->assertOk();
        }
        $this->as($this->admin)->getJson('/api/admin/users/list')->assertStatus(429);
    }

    public function test_role_and_permission_changes_revoke_sessions(): void
    {
        $target = $this->makeUser('attendee');
        $this->postJson('/api/auth/login', [
            'email' => $target->email,
            'password' => 'password123',
        ])->assertOk();
        $this->assertSame(1, $target->sessions()->whereNull('revokedAt')->count());

        $organizerRole = Role::where('name', 'organizer')->value('id');
        $this->as($this->admin)->postJson('/api/admin/roles/assign', [
            'userIds' => [$target->id, $target->id], // duplicates deduped
            'roleId' => $organizerRole,
        ])->assertOk()->assertJsonPath('updated', 1);
        $this->assertSame(0, $target->sessions()->whereNull('revokedAt')->count());

        // Permission change revokes again.
        $this->postJson('/api/auth/login', [
            'email' => $target->email,
            'password' => 'password123',
        ])->assertOk();
        $this->assertSame(1, $target->sessions()->whereNull('revokedAt')->count());
        $perm = Permission::create(['name' => 'events.create', 'riskLevel' => 'low']);
        $this->as($this->admin)->postJson('/api/admin/permissions/update', [
            'userId' => $target->id,
            'permissionIds' => [$perm->id],
            'action' => 'grant',
        ])->assertOk();
        $this->assertSame(0, $target->sessions()->whereNull('revokedAt')->count());
    }

    public function test_role_request_reject_and_deleted_target(): void
    {
        $target = $this->makeUser('attendee');
        $adminRole = Role::where('name', 'admin')->first();
        $req = AdminRoleRequest::create([
            'target_user_id' => $target->id,
            'role_id' => $adminRole->id,
            'requester_id' => $this->superAdmin->id,
            'status' => AdminRoleRequest::STATUS_PENDING,
        ]);

        // Requester cannot reject own request; second admin can, once.
        $this->as($this->superAdmin)->postJson("/api/admin/roles/requests/{$req->id}/reject")->assertForbidden();
        $second = $this->makeUser('superadmin');
        $this->as($second)->postJson("/api/admin/roles/requests/{$req->id}/reject")->assertOk();
        $this->as($second)->postJson("/api/admin/roles/requests/{$req->id}/reject")->assertStatus(409);

        // Approving a request whose target was deleted -> 404, not 500.
        $ghost = $this->makeUser('attendee');
        $req2 = AdminRoleRequest::create([
            'target_user_id' => $ghost->id,
            'role_id' => $adminRole->id,
            'requester_id' => $this->superAdmin->id,
            'status' => AdminRoleRequest::STATUS_PENDING,
        ]);
        // Deleting the target cascades the request (FK onDelete cascade),
        // so approving afterwards must be a clean 404, never a 500.
        // (disableForeignKeyConstraints cannot simulate an orphan here:
        // SQLite PRAGMA foreign_keys is a no-op inside the test
        // transaction, and PG constraints are not deferrable.)
        $ghost->forceDelete();
        $this->assertDatabaseMissing('admin_role_requests', ['id' => $req2->id]);
        $this->as($second)->postJson("/api/admin/roles/requests/{$req2->id}/approve")->assertNotFound();
    }
}

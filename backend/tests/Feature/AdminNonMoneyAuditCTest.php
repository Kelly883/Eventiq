<?php

namespace Tests\Feature;

use App\Features\admin\Models\AdminSettings;
use App\Features\Compliance\Jobs\GenerateComplianceReportJob;
use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Models\AdminApprovalRequest;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\Permission;
use App\Models\PermissionRequest;
use App\Models\Role;
use App\Models\User;
use Database\Seeders\AdminSettingsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;

/**
 * Regression suite for admin dashboard audit slice C (backend
 * non-money admin APIs): privilege-escalation peers, raw audit
 * serialization, maker-checker gaps, conditional claims.
 */
class AdminNonMoneyAuditCTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;
    private User $superAdmin;
    private User $superAdmin2;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'superadmin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        $this->admin = $this->makeUser('admin');
        $this->superAdmin = $this->makeUser('superadmin');
        $this->superAdmin2 = $this->makeUser('superadmin');
    }

    private function makeUser(string $role): User
    {
        $user = User::factory()->create([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ]);
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user;
    }

    private function as(User $user)
    {
        return $this->actingAs($user, 'sanctum');
    }

    public function test_plain_admin_cannot_touch_admin_roles_or_mint_functional_roles(): void
    {
        $custom = Role::create(['name' => 'moderator', 'description' => 'mod', 'isSystemRole' => false]);

        // Adding a role to a superadmin (and revoking their sessions)
        // is superadmin-only, like every peer admin-target write.
        $this->as($this->admin)->postJson("/api/admin/roles/{$custom->id}/assign", [
            'userId' => $this->superAdmin->id,
        ])->assertStatus(403);
        $this->as($this->admin)->postJson("/api/admin/roles/{$custom->id}/remove", [
            'userId' => $this->superAdmin->id,
        ])->assertStatus(403);

        // Functional role names are reserved for custom roles.
        $this->as($this->admin)->postJson('/api/admin/roles', ['name' => 'venue_staff'])
            ->assertStatus(422);
        // Trimmed duplicate is a 422, not a unique-violation 500.
        $this->as($this->admin)->postJson('/api/admin/roles', ['name' => 'moderator '])
            ->assertStatus(422);
    }

    public function test_high_risk_permissions_superadmin_only_both_directions(): void
    {
        $target = $this->makeUser('attendee');
        // admin-access is high-risk by name even unclassified.
        $perm = Permission::create(['name' => 'admin-access', 'group' => 'access']);

        $this->as($this->admin)->postJson('/api/admin/permissions/update', [
            'userId' => $target->id, 'permissionIds' => [$perm->id],
            'action' => 'grant', 'reason' => 'test', 'confirmHighRisk' => true,
        ])->assertStatus(403);

        $target->permissions()->sync([$perm->id]);
        $this->as($this->admin)->postJson('/api/admin/permissions/update', [
            'userId' => $target->id, 'permissionIds' => [$perm->id],
            'action' => 'revoke', 'reason' => 'test', 'confirmHighRisk' => true,
        ])->assertStatus(403);
        $this->assertTrue($target->permissions()->whereKey($perm->id)->exists());

        // Approving an admin-access request is likewise superadmin-only.
        $req = PermissionRequest::create([
            'userId' => $target->id, 'permissionId' => $perm->id,
            'reason' => 'please', 'status' => PermissionRequest::STATUS_PENDING,
        ]);
        $this->as($this->admin)->postJson("/api/admin/permission-requests/{$req->id}/approve")
            ->assertStatus(403);
        $this->as($this->superAdmin)->postJson("/api/admin/permission-requests/{$req->id}/approve")
            ->assertOk();
    }

    public function test_admin_audit_log_endpoint_sanitizes_rows(): void
    {
        AuditLog::create([
            'user_id' => $this->admin->id,
            'action' => 'role_assigned',
            'target_type' => 'user',
            'target_id' => (string) $this->admin->id,
            'status' => 'success',
            'ip_address' => '203.0.113.77',
            'user_agent' => 'SecretAgent/1.0',
            'compliance_classification' => 'internal',
            'metadata' => ['token' => 'should-not-leak'],
            'request_data' => ['password' => 'should-not-leak'],
        ]);

        $response = $this->as($this->admin)->getJson('/api/admin/audit-log')->assertOk();
        $body = $response->getContent();
        $this->assertStringNotContainsString('203.0.113.77', $body);
        $this->assertStringNotContainsString('should-not-leak', $body);
        $this->assertStringNotContainsString('SecretAgent', $body);
        $this->assertStringNotContainsString('request_data', $body);
    }

    public function test_destructive_settings_and_approval_reject_tier(): void
    {
        (new AdminSettingsSeeder)->run();

        // Retention decrease + support-email change are maker-checker
        // (retention is seeded non-editable; flip it on to exercise
        // the destructive-change gate itself).
        AdminSettings::byKey('system.audit_retention_days')->first()
            ->forceFill(['is_editable' => true])->save();
        $this->as($this->admin)->putJson('/api/admin/settings/system.audit_retention_days', [
            'settingValue' => 30,
        ])->assertStatus(202);
        $this->as($this->admin)->putJson('/api/admin/settings/platform.support_email', [
            'settingValue' => 'attacker@example.com',
        ])->assertStatus(202);
        $this->assertNotSame(
            'attacker@example.com',
            AdminSettings::byKey('platform.support_email')->first()->typedValue()
        );

        // A plain admin cannot reject a superadmin-only approval.
        $approval = AdminApprovalRequest::create([
            'type' => AdminApprovalRequest::TYPE_ADMIN_ACCOUNT_CREATE,
            'requester_id' => $this->superAdmin->id,
            'target_type' => 'user',
            'target_id' => 'new@example.com',
            'payload' => ['name' => 'N', 'email' => 'new@example.com', 'password_hash' => 'x'],
            'status' => AdminApprovalRequest::STATUS_PENDING,
            'expires_at' => now()->addDays(7),
        ]);
        $this->as($this->admin)->postJson("/api/admin/approvals/{$approval->id}/reject")
            ->assertStatus(403);
        $this->as($this->superAdmin2)->postJson("/api/admin/approvals/{$approval->id}/reject")
            ->assertOk();
    }

    public function test_admin_user_patch_guards(): void
    {
        // Suspension metadata on a superadmin by a plain admin.
        $this->as($this->admin)->patchJson("/api/admin/users/{$this->superAdmin->id}", [
            'suspensionReason' => 'annotated',
        ])->assertStatus(403);

        // Privileged role + status combined: nothing silently dropped.
        $target = $this->makeUser('attendee');
        $this->as($this->superAdmin)->patchJson("/api/admin/users/{$target->id}", [
            'role' => 'admin', 'status' => 'suspended',
        ])->assertStatus(422);
    }

    public function test_event_moderation_transitions_and_dashboard_range_cap(): void
    {
        $event = Event::factory()->create(['status' => 'draft']);
        $this->as($this->admin)->postJson("/api/admin/events/{$event->id}/flag", ['reason' => 'check'])
            ->assertOk()->assertJsonPath('data.status', 'flagged');
        $this->as($this->admin)->postJson("/api/admin/events/{$event->id}/unflag", ['reason' => 'ok'])
            ->assertOk()->assertJsonPath('data.status', 'draft');

        $this->as($this->admin)->getJson('/api/admin/dashboard/overview?start_date=2000-01-01&end_date=2026-01-01')
            ->assertStatus(422);
        $this->as($this->admin)->getJson('/api/admin/dashboard/metrics?start_date=2000-01-01&end_date=2026-01-01')
            ->assertStatus(422);
    }

    public function test_system_template_type_immutable_and_push_guards(): void
    {
        $template = EmailTemplate::create([
            'name' => 'Password reset', 'type' => 'password_reset',
            'subject' => 'Reset', 'html_body' => '<p>reset</p>',
            'is_active' => true, 'is_system_template' => true,
        ]);
        $this->as($this->admin)->patchJson("/api/admin/email-templates/{$template->id}", [
            'type' => 'marketing_blast',
        ])->assertStatus(403);
        $this->assertSame('password_reset', $template->fresh()->type);

        // click_action scheme allowlist + bypass_preferences tier.
        $this->as($this->admin)->postJson('/api/admin/push-templates', [
            'name' => 'x', 'type' => 'promo_x', 'title' => 'Hi', 'body' => 'Body',
            'click_action' => 'javascript:alert(1)',
        ])->assertStatus(422);
        $target = $this->makeUser('attendee');
        $this->as($this->admin)->postJson('/api/admin/push-templates/send-test', [
            'user_id' => $target->id, 'title' => 'Hi', 'body' => 'Body',
            'bypass_preferences' => true,
        ])->assertStatus(403);
    }

    public function test_delivery_retry_refuses_missing_ticket(): void
    {
        Queue::fake();
        $event = DeliveryEvent::factory()->create([
            'status' => 'failed', 'attempt_count' => 1, 'max_attempts' => 3,
            'ticket_id' => null,
        ]);
        $this->as($this->admin)->postJson("/api/admin/delivery/events/{$event->id}/retry")
            ->assertStatus(404);
    }

    public function test_compliance_generation_scope_recomputed_at_run(): void
    {
        // Queued while requester was plain (includes_restricted=false),
        // requester promoted before the job runs: the file must be
        // gated as restricted, not downloadable by plain admins.
        $generation = ComplianceReportGeneration::create([
            'report_code' => 'access_audit',
            'status' => 'queued',
            'requested_by' => $this->superAdmin->id,
            'filters' => [],
            'includes_restricted' => false,
        ]);

        (new GenerateComplianceReportJob($generation->id, 'access_audit', []))
            ->handle(app(\App\Features\Compliance\Services\ComplianceReportService::class));

        $generation->refresh();
        $this->assertSame('ready', $generation->status);
        $this->assertTrue((bool) $generation->includes_restricted);

        // A second run does not re-claim a ready generation.
        (new GenerateComplianceReportJob($generation->id, 'access_audit', []))
            ->handle(app(\App\Features\Compliance\Services\ComplianceReportService::class));
        $this->assertSame('ready', $generation->fresh()->status);
    }
}

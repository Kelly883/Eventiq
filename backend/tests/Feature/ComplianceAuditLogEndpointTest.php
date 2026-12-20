<?php

namespace Tests\Feature;

use App\Features\Compliance\Enums\AuditLogAction;
use App\Features\Compliance\Enums\AuditLogStatus;
use App\Features\Compliance\Enums\ComplianceClassification;
use App\Features\Compliance\Models\AuditLog;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ComplianceAuditLogEndpointTest extends TestCase
{
    use RefreshDatabase;

    private function makeAdmin(): User
    {
        $adminRole = Role::firstOrCreate(
            ['name' => 'admin'],
            ['description' => 'Administrator', 'isSystemRole' => true]
        );
        $user = User::factory()->create();
        $user->roles()->attach($adminRole);
        return $user;
    }

    private function makeRegularUser(): User
    {
        $role = Role::firstOrCreate(
            ['name' => 'organizer'],
            ['description' => 'Event Organizer']
        );
        $user = User::factory()->create();
        $user->roles()->attach($role);
        return $user;
    }

    private function createAuditLog(array $overrides = []): AuditLog
    {
        return AuditLog::create(array_merge([
            'user_id' => $this->makeAdmin()->id,
            'action' => AuditLogAction::USER_LOGIN->value,
            'target_type' => 'user',
            'target_id' => 'test-target-id',
            'description' => 'Test audit log entry',
            'status' => AuditLogStatus::SUCCESS->value,
            'compliance_classification' => ComplianceClassification::INTERNAL->value,
            'ip_address' => '203.0.113.42',
            'user_agent' => 'Mozilla/5.0',
            'source' => 'web',
            'changed_fields' => ['field' => 'value'],
            'metadata' => ['requestId' => 'req-123'],
            'retention_date' => now()->addYears(7),
        ], $overrides));
    }

    public function test_index_filters_by_action(): void
    {
        $this->createAuditLog(['action' => AuditLogAction::USER_LOGIN->value]);
        $this->createAuditLog(['action' => AuditLogAction::EVENT_CREATED->value]);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs?action=user_login');

        $response->assertOk();
        $this->assertCount(1, $response->json('data'));
        $this->assertEquals('user_login', $response->json('data.0.action'));
    }

    public function test_index_filters_by_target_type(): void
    {
        $this->createAuditLog(['target_type' => 'user']);
        $this->createAuditLog(['target_type' => 'event']);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs?targetType=event');

        $response->assertOk();
        $this->assertCount(1, $response->json('data'));
        $this->assertEquals('event', $response->json('data.0.targetType'));
    }

    public function test_index_filters_by_status(): void
    {
        $this->createAuditLog(['status' => AuditLogStatus::SUCCESS->value]);
        $this->createAuditLog(['status' => AuditLogStatus::FAILURE->value]);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs?status=failure');

        $response->assertOk();
        $this->assertCount(1, $response->json('data'));
        $this->assertEquals('failure', $response->json('data.0.status'));
    }

    public function test_index_filters_by_classification(): void
    {
        $this->createAuditLog(['compliance_classification' => ComplianceClassification::INTERNAL->value]);
        $this->createAuditLog(['compliance_classification' => ComplianceClassification::RESTRICTED->value]);

        // Restricted rows are superadmin-only (classification gating).
        $superAdmin = $this->makeAdmin();
        $superAdmin->forceFill(['role' => 'superadmin'])->save();

        $response = $this->actingAs($superAdmin, 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs?classification=restricted');

        $response->assertOk();
        $this->assertCount(1, $response->json('data'));
        $this->assertEquals('restricted', $response->json('data.0.complianceClassification'));
    }

    public function test_index_filters_by_user_id(): void
    {
        $admin = $this->makeAdmin();
        $otherAdmin = $this->makeAdmin();

        $this->createAuditLog(['user_id' => $admin->id]);
        $this->createAuditLog(['user_id' => $otherAdmin->id]);

        $response = $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs?userId=' . $admin->id);

        $response->assertOk();
        $this->assertCount(1, $response->json('data'));
        $this->assertEquals((string) $admin->id, $response->json('data.0.userId'));
    }

    public function test_index_sorts_by_action(): void
    {
        $this->createAuditLog(['action' => AuditLogAction::TICKET_VOIDED->value]);
        $this->createAuditLog(['action' => AuditLogAction::USER_LOGIN->value]);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs?sortBy=action&sortOrder=asc');

        $response->assertOk();
        $this->assertEquals('ticket_voided', $response->json('data.0.action'));
        $this->assertEquals('user_login', $response->json('data.1.action'));
    }

    public function test_index_sorts_by_status(): void
    {
        $this->createAuditLog(['status' => AuditLogStatus::SUCCESS->value]);
        $this->createAuditLog(['status' => AuditLogStatus::FAILURE->value]);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs?sortBy=status&sortOrder=asc');

        $response->assertOk();
        $this->assertEquals('failure', $response->json('data.0.status'));
        $this->assertEquals('success', $response->json('data.1.status'));
    }

    public function test_index_returns_summary_metrics(): void
    {
        $this->createAuditLog(['status' => 'success']);
        $this->createAuditLog(['status' => 'failure']);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs');

        $response->assertOk();
        $this->assertArrayHasKey('summary', $response->json());
        $this->assertArrayHasKey('totalEvents', $response->json('summary'));
        $this->assertArrayHasKey('successRate', $response->json('summary'));
        $this->assertArrayHasKey('failedCount', $response->json('summary'));
    }

    public function test_index_masks_ip_addresses(): void
    {
        $this->createAuditLog(['ip_address' => '203.0.113.42']);
        $this->createAuditLog(['ip_address' => '2001:db8::1']);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs');

        $response->assertOk();
        $ipAddresses = collect($response->json('data'))->pluck('ipAddress');
        $this->assertTrue($ipAddresses->contains('203.xxx.xxx.xxx'));
        $this->assertTrue($ipAddresses->contains('2001:xxxx:xxxx:xxxx:xxxx:xxxx:xxxx:xxxx'));
    }

    public function test_export_returns_csv_content(): void
    {
        $this->createAuditLog(['action' => AuditLogAction::USER_LOGIN->value, 'ip_address' => '203.0.113.42']);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs/export?format=csv');

        $response->assertOk()
            ->assertHeader('Content-Type', 'text/csv; charset=utf-8')
            ->assertHeader('Content-Disposition');
        $this->assertStringContainsString('user_login', $response->streamedContent());
        $this->assertStringContainsString('203.xxx.xxx.xxx', $response->streamedContent());
    }

    public function test_export_returns_json_content(): void
    {
        $this->createAuditLog(['action' => 'user_login']);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs/export?format=json');

        $response->assertOk()
            ->assertHeader('Content-Type', 'application/json')
            ->assertHeader('Content-Disposition');
        $this->assertJson($response->streamedContent());
    }

    public function test_bulk_tag_updates_logs(): void
    {
        $log1 = $this->createAuditLog();
        $log2 = $this->createAuditLog();

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
                'logIds' => [$log1->id, $log2->id],
                'tag' => 'reviewed',
            ]);

        $response->assertOk()
            ->assertJson(['updated' => 2]);

        $this->assertDatabaseHas('audit_log_tags', [
            'audit_log_id' => $log1->id,
            'tag' => 'reviewed',
        ]);
        $this->assertDatabaseHas('audit_log_tags', [
            'audit_log_id' => $log2->id,
            'tag' => 'reviewed',
        ]);
    }

    public function test_bulk_tag_requires_valid_uuids(): void
    {
        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
                'logIds' => ['not-a-uuid'],
                'tag' => 'reviewed',
            ]);

        $response->assertUnprocessable();
    }

    public function test_non_admin_cannot_bulk_tag(): void
    {
        $response = $this->actingAs($this->makeRegularUser(), 'sanctum')
            ->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
                'logIds' => ['not-a-uuid'],
                'tag' => 'reviewed',
            ]);

        $response->assertForbidden();
    }

    public function test_unauthenticated_user_cannot_bulk_tag(): void
    {
        $response = $this->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
            'logIds' => ['not-a-uuid'],
            'tag' => 'reviewed',
        ]);

        $response->assertUnauthorized();
    }

    // ── PRD step 158 ────────────────────────────────────────────────
    public function test_prd_list_and_details_alias_routes(): void
    {
        $log = $this->createAuditLog();
        $admin = $this->makeAdmin();
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs/list')->assertOk()
            ->assertJsonStructure(['data', 'summary', 'meta']);
        $this->actingAs($admin, 'sanctum')
            ->getJson("/api/admin/compliance/audit-logs/{$log->id}/details")->assertOk()
            ->assertJsonPath('data.id', $log->id);
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs/' . \Illuminate\Support\Str::uuid() . '/details')
            ->assertNotFound();
    }

    public function test_list_honours_prd_start_and_end_date(): void
    {
        // audit_logs is immutable and created_at is not fillable;
        // create the old row under travelled time.
        $this->travelTo(now()->subDays(30));
        $this->createAuditLog();
        $this->travelBack();
        $this->createAuditLog();
        $r = $this->actingAs($this->makeAdmin(), 'sanctum')->getJson(
            '/api/admin/compliance/audit-logs/list?startDate=' . now()->subDay()->toDateString()
            . '&endDate=' . now()->addDay()->toDateString()
        )->assertOk();
        $this->assertCount(1, $r->json('data'));
        $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs/list?startDate=bogus')->assertStatus(422);
    }

    public function test_bulk_tag_prd_shape_limits_and_honest_count(): void
    {
        $log = $this->createAuditLog();
        $admin = $this->makeAdmin();
        // PRD tag + notes accepted; count reflects newly tagged rows.
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
            'logIds' => [$log->id], 'tag' => 'compliance_review', 'notes' => 'Q4 review',
        ])->assertOk()->assertJsonPath('updated', 1)->assertJsonPath('count', 1);
        // Re-tagging the same row is not double-counted.
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
            'logIds' => [$log->id], 'tag' => 'compliance_review',
        ])->assertOk()->assertJsonPath('updated', 0);
        // Unknown ids are silently skipped (anti-enumeration), not 422.
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
            'logIds' => [(string) \Illuminate\Support\Str::uuid()], 'tag' => 'incident_investigation',
        ])->assertOk()->assertJsonPath('updated', 0);
        // Max 100 ids, notes max 500.
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
            'logIds' => array_fill(0, 101, (string) \Illuminate\Support\Str::uuid()), 'tag' => 'reviewed',
        ])->assertStatus(422);
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
            'logIds' => [$log->id], 'tag' => 'reviewed', 'notes' => str_repeat('x', 501),
        ])->assertStatus(422);
    }

    public function test_report_generate_accepts_prd_report_type_shape(): void
    {
        \Illuminate\Support\Facades\Queue::fake();
        $admin = $this->makeAdmin();
        $r = $this->actingAs($admin, 'sanctum')->postJson('/api/admin/compliance/reports/generate', [
            'reportType' => 'payment_audit',
            'startDate' => now()->subDays(7)->toIso8601String(),
            'endDate' => now()->subDay()->toIso8601String(),
            'format' => 'csv',
        ])->assertOk();
        $this->assertNotEmpty($r->json('jobId'));
        // Future end date and inverted range are rejected.
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/compliance/reports/generate', [
            'reportType' => 'data_access',
            'startDate' => now()->subDay()->toIso8601String(),
            'endDate' => now()->addDays(2)->toIso8601String(),
        ])->assertStatus(422);
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/compliance/reports/generate', [
            'reportType' => 'bogus',
            'startDate' => now()->subDays(2)->toIso8601String(),
            'endDate' => now()->subDay()->toIso8601String(),
        ])->assertStatus(422);
    }
}

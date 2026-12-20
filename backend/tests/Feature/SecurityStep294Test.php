<?php
namespace Tests\Feature;
use App\Features\Compliance\Models\AuditLog;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;
/** PRD 294: compliance lockdown. Export action name is the shipped
 * compliance.audit_logs.export (PRD data_export_requested predates it). */
class SecurityStep294Test extends TestCase
{
    use RefreshDatabase;
    private User $user; private User $admin;
    protected function setUp(): void
    {
        parent::setUp(); Queue::fake();
        $mk = function (string $role = 'attendee') {
            $u = User::factory()->create(['role' => $role, 'status' => 'active']);
            $u->roles()->attach(Role::firstOrCreate(['name' => $role], ['description' => $role]));
            return $u;
        };
        $this->user = $mk(); $this->admin = $mk('admin');
    }
    public function test_gates_all_endpoints(): void
    {
        $id = fake()->uuid();
        $gets = ['/api/admin/compliance/audit-logs/list',
            "/api/admin/compliance/audit-logs/{$id}/details",
            '/api/admin/compliance/audit-logs/export'];
        foreach ($gets as $url) { $this->getJson($url)->assertUnauthorized(); }
        $this->postJson('/api/admin/compliance/audit-logs/bulk-tag', [])->assertUnauthorized();
        $this->postJson('/api/admin/compliance/reports/generate', [])->assertUnauthorized();
        foreach ($gets as $url) {
            $this->actingAs($this->user, 'sanctum')->getJson($url)->assertForbidden();
        }
        $this->actingAs($this->user, 'sanctum')
            ->postJson('/api/admin/compliance/audit-logs/bulk-tag', [])->assertForbidden();
        $this->actingAs($this->user, 'sanctum')
            ->postJson('/api/admin/compliance/reports/generate', [])->assertForbidden();
        $this->flushHeaders();
        $this->withHeader('Authorization', 'Bearer fake-294')
            ->getJson($gets[0])->assertUnauthorized();
    }
    public function test_masking_sanitizing_truncation_and_export_audit(): void
    {
        $log = AuditLog::factory()->create([
            'user_id' => $this->admin->id,
            'ip_address' => '203.0.113.77',
            'user_agent' => str_repeat('A', 600),
            'request_data' => ['password' => 'hunter2-secret', 'card_number' => '4242424242424242'],
        ]);
        $a = $this->actingAs($this->admin, 'sanctum');
        $resp = $a->getJson("/api/admin/compliance/audit-logs/{$log->id}/details")->assertOk();
        $this->assertStringNotContainsString('203.0.113.77', $resp->getContent());
        $this->assertStringNotContainsString('hunter2-secret', $resp->getContent());
        $this->assertStringNotContainsString('4242424242424242', $resp->getContent());
        $this->assertLessThanOrEqual(255, strlen((string) $resp->json('data.userAgent')));
        $a->get('/api/admin/compliance/audit-logs/export')->assertOk();
        $this->assertDatabaseHas('audit_logs', ['action' => 'compliance.audit_logs.export']);
        // Immutability: no update/delete routes exist.
        $a->putJson("/api/admin/compliance/audit-logs/{$log->id}", ['action' => 'x'])->assertStatus(405);
        $a->deleteJson("/api/admin/compliance/audit-logs/{$log->id}")->assertStatus(405);
        // Bulk-tag validation.
        $a->postJson('/api/admin/compliance/audit-logs/bulk-tag',
            ['logIds' => ['not-uuid'], 'tag' => 'reviewed'])->assertStatus(422);
        $a->postJson('/api/admin/compliance/audit-logs/bulk-tag',
            ['logIds' => [$log->id], 'tag' => 'bogus-tag'])->assertStatus(422);
    }
    public function test_rate_limits(): void
    {
        $a = $this->actingAs($this->admin, 'sanctum');
        for ($i = 0; $i < 5; $i++) { $a->get('/api/admin/compliance/audit-logs/export')->assertOk(); }
        $a->get('/api/admin/compliance/audit-logs/export')->assertStatus(429);
        for ($i = 0; $i < 10; $i++) {
            $a->postJson('/api/admin/compliance/audit-logs/bulk-tag',
                ['logIds' => [fake()->uuid()], 'tag' => 'reviewed'])->assertOk();
        }
        $a->postJson('/api/admin/compliance/audit-logs/bulk-tag',
            ['logIds' => [fake()->uuid()], 'tag' => 'reviewed'])->assertStatus(429);
    }
}

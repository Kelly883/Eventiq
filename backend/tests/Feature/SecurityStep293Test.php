<?php
namespace Tests\Feature;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;
/** PRD 293: admin panel RBAC. Batch F: write bucket tightened to
 * the checklist 5/min; shared console reads 60/min (ACCEPTED-
 * DEVIATION from 20 — dashboard polls 3 GETs/min and the bucket is
 * shared across all console sections; per-section buckets are
 * 20/min or below). Maker-checker covers destructive actions, admin
 * user email stays visible to admins (operational need; PII views
 * audited). */
class SecurityStep293Test extends TestCase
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
    public function test_gates_and_headers(): void
    {
        foreach (['/api/admin/dashboard', '/api/admin/users', '/api/admin/events',
                  '/api/admin/payments', '/api/admin/settings', '/api/admin/audit-logs'] as $url) {
            $this->getJson($url)->assertUnauthorized();
        }
        foreach (['/api/admin/dashboard', '/api/admin/users', '/api/admin/events',
                  '/api/admin/payments', '/api/admin/settings', '/api/admin/audit-logs'] as $url) {
            $this->actingAs($this->user, 'sanctum')->getJson($url)->assertForbidden();
        }
        $resp = $this->actingAs($this->admin, 'sanctum')->getJson('/api/admin/dashboard')->assertOk();
        $resp->assertHeader('X-Content-Type-Options', 'nosniff');
        $resp->assertHeader('X-Frame-Options', 'DENY');
        $this->assertNotNull($resp->headers->get('Content-Security-Policy'));
        // PII list view is audit-logged.
        $this->actingAs($this->admin, 'sanctum')->getJson('/api/admin/users')->assertOk();
        $this->assertDatabaseHas('audit_logs', ['action' => 'admin_users_viewed']);
    }
    public function test_suspended_admin_and_validation(): void
    {
        $suspended = User::factory()->create(['role' => 'admin', 'status' => 'suspended']);
        $suspended->roles()->attach(Role::firstOrCreate(['name' => 'admin'], ['description' => 'admin']));
        $token = $suspended->createToken('t293')->plainTextToken;
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/admin/dashboard')->assertForbidden();
        $this->flushHeaders();
        $a = $this->actingAs($this->admin, 'sanctum');
        // SQLi-shaped search is a bound parameter, not an error/oracle.
        $a->getJson("/api/admin/users?search=".urlencode("' OR 1=1 --"))->assertOk();
        $a->postJson('/api/admin/users/'.$this->user->id.'/suspend', ['reason' => ['x']])->assertStatus(422);
        $a->postJson('/api/admin/events/1/flag', [])->assertStatus(422);
    }
    public function test_admin_write_rate_limit(): void
    {
        $a = $this->actingAs($this->admin, 'sanctum');
        for ($i = 0; $i < 5; $i++) {
            $a->postJson('/api/admin/events/999999/flag', ['reason' => 'x'])->assertNotFound();
        }
        $a->postJson('/api/admin/events/999999/flag', ['reason' => 'x'])->assertStatus(429);
    }
}

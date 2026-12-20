<?php
namespace Tests\Feature;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;
/** PRD 291: refund lockdown. Validation 422 (Laravel), non-owner status
 * 404 anti-enumeration (existing RefundRequestTest covers owner/duplicate/
 * window/eligibility), explanation cap 5000 = shipped contract (PRD 500
 * predates it; frontend mirrors 5000). */
class SecurityStep291Test extends TestCase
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
    public function test_auth_and_admin_gates(): void
    {
        $this->postJson('/api/refunds/request', [])->assertUnauthorized();
        $this->getJson('/api/refunds/status/'.fake()->uuid())->assertUnauthorized();
        $this->getJson('/api/admin/refunds')->assertUnauthorized();
        $this->getJson('/api/admin/refunds/export')->assertUnauthorized();
        $u = $this->actingAs($this->user, 'sanctum');
        $u->getJson('/api/admin/refunds')->assertForbidden();
        $u->getJson('/api/admin/refunds/export')->assertForbidden();
        $u->putJson('/api/admin/refunds/'.fake()->uuid().'/approve', [])->assertForbidden();
        $this->actingAs($this->admin, 'sanctum')->getJson('/api/admin/refunds')->assertOk();
        $this->flushHeaders();
        $this->withHeader('Authorization', 'Bearer fake-token-291')
            ->getJson('/api/admin/refunds')->assertUnauthorized();
    }
    public function test_validation_and_smuggled_fields(): void
    {
        $u = $this->actingAs($this->user, 'sanctum');
        $base = ['ticket_id' => fake()->uuid(), 'reason' => 'other',
            'refund_method' => 'store_credit'];
        $u->postJson('/api/refunds/request', array_merge($base, ['reason' => 'bogus']))->assertStatus(422);
        $u->postJson('/api/refunds/request', array_merge($base, ['refund_method' => 'cash']))->assertStatus(422);
        $u->postJson('/api/refunds/request', array_merge($base, ['explanation' => str_repeat('x', 5001)]))->assertStatus(422);
        $u->postJson('/api/refunds/request', array_merge($base, ['user_id' => $this->admin->id]))->assertStatus(422);
        $u->postJson('/api/refunds/request', array_merge($base, ['refund_amount' => 999999]))->assertStatus(422);
        $fresh = User::factory()->create(['role' => 'attendee', 'status' => 'active']);
        $v = $this->actingAs($fresh, 'sanctum');
        $v->postJson('/api/refunds/request', array_merge($base, ['status' => 'approved']))->assertStatus(422);
        // Unknown ticket: validation exists-rule 422, no enumeration oracle beyond that.
        $v->postJson('/api/refunds/request', $base)->assertStatus(422);
        // Non-owner/unknown status is 404, never 403.
        $v->getJson('/api/refunds/status/'.fake()->uuid())->assertNotFound();
    }
    public function test_export_is_audited(): void
    {
        $this->actingAs($this->admin, 'sanctum')->get('/api/admin/refunds/export')->assertOk();
        $this->assertDatabaseHas('audit_logs', ['action' => 'refund.export']);
    }
    public function test_rate_limits(): void
    {
        // POST request: 5/hour per user.
        $u = $this->actingAs($this->user, 'sanctum');
        for ($i = 0; $i < 5; $i++) {
            $u->postJson('/api/refunds/request', [])->assertStatus(422);
        }
        $u->postJson('/api/refunds/request', [])->assertStatus(429);
        // Appeal write bucket: 5/min (404s still count).
        for ($i = 0; $i < 5; $i++) {
            $u->postJson('/api/refunds/'.fake()->uuid().'/appeal', ['reason' => 'please'])->assertNotFound();
        }
        $u->postJson('/api/refunds/'.fake()->uuid().'/appeal', ['reason' => 'please'])->assertStatus(429);
        // Admin read 20/min, export 5/min.
        $a = $this->actingAs($this->admin, 'sanctum');
        for ($i = 0; $i < 20; $i++) { $a->getJson('/api/admin/refunds')->assertOk(); }
        $a->getJson('/api/admin/refunds')->assertStatus(429);
        for ($i = 0; $i < 5; $i++) { $a->get('/api/admin/refunds/export')->assertOk(); }
        $a->get('/api/admin/refunds/export')->assertStatus(429);
    }
}

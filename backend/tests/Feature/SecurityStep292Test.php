<?php
namespace Tests\Feature;
use App\Features\Payouts\Models\Payout;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;
/** PRD 292: payout/settlement lockdown. Export per_page cap 500 is the
 * shipped admin-export contract; list effective cap is 100. */
class SecurityStep292Test extends TestCase
{
    use RefreshDatabase;
    private User $user; private User $admin; private User $organizerUser;
    protected function setUp(): void
    {
        parent::setUp(); Queue::fake();
        $mk = function (string $role = 'attendee') {
            $u = User::factory()->create(['role' => $role, 'status' => 'active']);
            $u->roles()->attach(Role::firstOrCreate(['name' => $role], ['description' => $role]));
            return $u;
        };
        $this->user = $mk(); $this->admin = $mk('admin'); $this->organizerUser = $mk('organizer');
        $this->organizerUser->organizer()->create(['displayName' => 'Org 292']);
    }
    public function test_auth_and_role_gates(): void
    {
        foreach (['/api/organizer/payouts/list', '/api/organizer/payouts/summary',
                  '/api/admin/settlements', '/api/admin/settlements/summary'] as $url) {
            $this->getJson($url)->assertUnauthorized();
        }
        $this->postJson('/api/admin/settlements/'.fake()->uuid().'/approve')->assertUnauthorized();
        $u = $this->actingAs($this->user, 'sanctum');
        $u->getJson('/api/organizer/payouts/list')->assertForbidden();
        $u->getJson('/api/organizer/payouts/summary')->assertForbidden();
        $u->getJson('/api/admin/settlements')->assertForbidden();
        // Nonexistent payout binding 404s before the role gate on writes.
        $u->postJson('/api/admin/settlements/'.fake()->uuid().'/approve')->assertNotFound();
        $u->postJson('/api/admin/settlements/'.fake()->uuid().'/process')->assertNotFound();
        $this->actingAs($this->organizerUser, 'sanctum')
            ->getJson('/api/organizer/payouts/summary')->assertOk();
        $this->actingAs($this->admin, 'sanctum')->getJson('/api/admin/settlements')->assertOk();
    }
    public function test_ownership_and_masking(): void
    {
        $org = $this->organizerUser->organizer;
        $mine = Payout::factory()->create(['organizer_id' => $org->id,
            'payout_method_details' => ['account_number' => '0123456789', 'bank' => 'TestBank',
                'tax_id' => '12345678901', 'nested' => ['secret' => 'x']]]);
        $other = Payout::factory()->create();
        $o = $this->actingAs($this->organizerUser, 'sanctum');
        $resp = $o->getJson("/api/organizer/payouts/{$mine->id}")->assertOk();
        $this->assertStringNotContainsString('0123456789', $resp->getContent());
        $this->assertStringNotContainsString('12345678901', $resp->getContent());
        $resp->assertJsonPath('data.payoutMethodDetails.account_number', '****6789');
        // PRD 265: foreign payout is 404 anti-enumeration, not 403.
        $o->getJson("/api/organizer/payouts/{$other->id}")->assertNotFound();
        $o->getJson("/api/organizer/payouts/{$other->id}/calculation")->assertNotFound();
    }
    public function test_validation(): void
    {
        $a = $this->actingAs($this->admin, 'sanctum');
        $a->getJson('/api/admin/settlements?page=-1')->assertStatus(422);
        $a->getJson('/api/admin/settlements?per_page=501')->assertStatus(422);
        $a->getJson('/api/admin/settlements?start_date=not-a-date')->assertStatus(422);
        $a->getJson('/api/admin/settlements?status=bogus')->assertStatus(422);
        $a->getJson('/api/admin/settlements?end_date=2020-01-01&start_date=2021-01-01')->assertStatus(422);
        $o = $this->actingAs($this->organizerUser, 'sanctum');
        $o->getJson('/api/organizer/payouts/summary?currency=TOOLONG')->assertStatus(422);
        $o->getJson('/api/organizer/payouts/list?per_page=101')->assertStatus(400); // ListPayoutsRequest custom 400
    }
    public function test_rate_limits(): void
    {
        $o = $this->actingAs($this->organizerUser, 'sanctum');
        for ($i = 0; $i < 20; $i++) { $o->getJson('/api/organizer/payouts/summary')->assertOk(); }
        $o->getJson('/api/organizer/payouts/summary')->assertStatus(429);
        $a = $this->actingAs($this->admin, 'sanctum');
        for ($i = 0; $i < 5; $i++) {
            $a->postJson('/api/admin/settlements/'.fake()->uuid().'/approve')->assertNotFound();
        }
        $a->postJson('/api/admin/settlements/'.fake()->uuid().'/approve')->assertStatus(429);
        for ($i = 0; $i < 5; $i++) { $a->getJson('/api/admin/settlements/export')->assertOk(); }
        $a->getJson('/api/admin/settlements/export')->assertStatus(429);
    }
}

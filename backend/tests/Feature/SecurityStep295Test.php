<?php
namespace Tests\Feature;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;
/** PRD 295: offline sync lockdown. Shipped scope is organizer/staff
 * check-in window (ended >24h ago excluded), device token+secret,
 * alias throttle 10/min + canonical 60/min (PRD 5/hr breaks paging). */
class SecurityStep295Test extends TestCase
{
    use RefreshDatabase;
    private User $user; private User $other; private string $token; private string $secret;
    protected function setUp(): void
    {
        parent::setUp(); Queue::fake();
        $mk = function () {
            $u = User::factory()->create(['role' => 'organizer', 'status' => 'active']);
            $u->roles()->attach(Role::firstOrCreate(['name' => 'organizer'], ['description' => 'organizer']));
            return $u;
        };
        $this->user = $mk(); $this->other = $mk();
        $this->token = strtolower(bin2hex(random_bytes(32)));
        $resp = $this->actingAs($this->user, 'sanctum')->postJson('/api/notifications/device-tokens', [
            'token' => $this->token, 'provider' => 'offline', 'device_type' => 'web',
            'offline_enabled' => true])->assertCreated();
        $this->secret = $resp->json('data.deviceSecret');
    }
    private function headers(): array
    {
        return ['X-Device-Token' => $this->token, 'X-Device-Secret' => $this->secret];
    }
    public function test_auth_and_device_ownership(): void
    {
        auth()->forgetGuards(); // setUp registered device as user
        $this->getJson('/api/me/tickets/for-offline-sync')->assertUnauthorized();
        $this->patchJson("/api/notifications/device-tokens/{$this->token}/offline-status",
            ['offline_enabled' => true])->assertUnauthorized();
        $u = $this->actingAs($this->user, 'sanctum');
        $u->getJson('/api/me/tickets/for-offline-sync')->assertStatus(400); // missing device headers
        $u->getJson('/api/me/tickets/for-offline-sync', $this->headers())->assertOk();
        // Another user presenting this device token+secret: 404.
        $this->actingAs($this->other, 'sanctum')
            ->getJson('/api/me/tickets/for-offline-sync', $this->headers())->assertNotFound();
        $this->actingAs($this->other, 'sanctum')
            ->patchJson("/api/notifications/device-tokens/{$this->token}/offline-status",
                ['offline_enabled' => false])->assertNotFound();
        // Wrong secret: 404, no oracle.
        $this->actingAs($this->user, 'sanctum')->getJson('/api/me/tickets/for-offline-sync',
            ['X-Device-Token' => $this->token, 'X-Device-Secret' => 'wrong'])->assertNotFound();
    }
    public function test_sync_param_and_enqueue_validation(): void
    {
        $u = $this->actingAs($this->user, 'sanctum');
        $u->getJson('/api/offline-sync/tickets?cursor=not-a-uuid', $this->headers())->assertStatus(422);
        $u->getJson('/api/offline-sync/tickets?per_page=501', $this->headers())->assertStatus(422);
        $u->getJson('/api/offline-sync/tickets?per_page=abc', $this->headers())->assertStatus(422);
        $u->getJson('/api/offline-sync/tickets?since=not-a-date', $this->headers())->assertStatus(422);
        $ticketId = fake()->uuid();
        $base = ['op_type' => 'check_in', 'entity_id' => $ticketId,
            'client_mutation_id' => 'm1', 'payload' => ['ticket_id' => $ticketId]];
        // Payload/entity binding: a mismatched payload ticket is rejected.
        $u->postJson('/api/offline-sync/enqueue',
            array_merge($base, ['payload' => ['ticket_id' => fake()->uuid()]]),
            $this->headers())->assertStatus(422);
        $u->postJson('/api/offline-sync/enqueue', array_merge($base, ['op_type' => 'delete_everything']),
            $this->headers())->assertStatus(422);
        $u->postJson('/api/offline-sync/enqueue', array_merge($base, ['entity_id' => 'x']),
            $this->headers())->assertStatus(422);
        $u->postJson('/api/offline-sync/enqueue', $base, $this->headers())->assertOk();
        $u->postJson('/api/offline-sync/apply-due?limit=9999', [], $this->headers())->assertStatus(422);
        $u->postJson('/api/offline-sync/apply-due?limit=-1', [], $this->headers())->assertStatus(422);
    }
    public function test_alias_rate_limit(): void
    {
        $u = $this->actingAs($this->user, 'sanctum');
        for ($i = 0; $i < 10; $i++) {
            $u->getJson('/api/me/tickets/for-offline-sync', $this->headers())->assertOk();
        }
        $u->getJson('/api/me/tickets/for-offline-sync', $this->headers())->assertStatus(429);
    }
}

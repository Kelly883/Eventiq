<?php
namespace Tests\Feature;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;
/** PRD 290: push lockdown. Validation 422; device token never echoed. */
class SecurityStep290Test extends TestCase
{
    use RefreshDatabase;
    private User $user; private User $other; private User $admin;
    protected function setUp(): void
    {
        parent::setUp();
        Queue::fake();
        $mk = function (string $role = 'attendee') {
            $u = User::factory()->create(['role' => $role, 'status' => 'active']);
            $u->roles()->attach(Role::firstOrCreate(['name' => $role], ['description' => $role]));
            return $u;
        };
        $this->user = $mk(); $this->other = $mk(); $this->admin = $mk('admin');
    }
    private function register(User $u, string $token = 'device-token-290-secret')
    {
        return $this->actingAs($u, 'sanctum')->postJson('/api/notifications/device-tokens', [
            'token' => $token, 'provider' => 'fcm', 'device_type' => 'android']);
    }
    public function test_auth_and_admin_gates(): void
    {
        $this->postJson('/api/notifications/device-tokens', [])->assertUnauthorized();
        $this->deleteJson('/api/notifications/device-tokens', [])->assertUnauthorized();
        $this->getJson('/api/admin/push-templates')->assertUnauthorized();
        $this->postJson('/api/admin/push-templates', [])->assertUnauthorized();
        $this->postJson('/api/admin/push-templates/send-test', [])->assertUnauthorized();
        $this->putJson('/api/push-notifications/preferences', [])->assertUnauthorized();
        $a = $this->actingAs($this->user, 'sanctum');
        $a->getJson('/api/admin/push-templates')->assertForbidden();
        $a->postJson('/api/admin/push-templates', ['name' => 'x', 'type' => 'custom_x', 'title' => 't', 'body' => 'b'])->assertForbidden();
        $a->postJson('/api/admin/push-templates/send-test', ['user_id' => $this->user->id])->assertForbidden();
        $this->actingAs($this->admin, 'sanctum')->getJson('/api/admin/push-templates')->assertOk();
        $this->withHeader('Authorization', 'Bearer fake-290')->getJson('/api/admin/push-templates')->assertUnauthorized();
    }
    public function test_device_token_ownership_and_no_echo(): void
    {
        $resp = $this->register($this->user)->assertCreated();
        $this->assertStringNotContainsString('device-token-290-secret', $resp->getContent());
        // Smuggled user_id rejected; token always belongs to caller.
        $this->actingAs($this->user, 'sanctum')->postJson('/api/notifications/device-tokens', [
            'token' => 'tok-2', 'provider' => 'fcm', 'device_type' => 'web', 'user_id' => $this->other->id,
        ])->assertStatus(422);
        // Other user cannot delete it (404, anti-enumeration).
        $this->actingAs($this->other, 'sanctum')->deleteJson('/api/notifications/device-tokens',
            ['token' => 'device-token-290-secret'])->assertNotFound();
        $this->actingAs($this->user, 'sanctum')->deleteJson('/api/notifications/device-tokens',
            ['token' => 'device-token-290-secret'])->assertNoContent();
        // Validation.
        $u = $this->actingAs($this->user, 'sanctum');
        $u->postJson('/api/notifications/device-tokens', ['token' => '', 'provider' => 'fcm', 'device_type' => 'web'])->assertStatus(422);
        $u->postJson('/api/notifications/device-tokens', ['token' => 't', 'provider' => 'fcm', 'device_type' => 'windows'])->assertStatus(422);
        $u->postJson('/api/notifications/device-tokens', ['token' => ['x'], 'provider' => 'fcm', 'device_type' => 'web'])->assertStatus(422);
    }
    public function test_template_validation_and_sanitization(): void
    {
        $a = $this->actingAs($this->admin, 'sanctum');
        $base = ['name' => 'Promo', 'type' => 'promo_290', 'title' => 'Hi', 'body' => 'Body'];
        $a->postJson('/api/admin/push-templates', array_merge($base, ['title' => str_repeat('x', 66)]))->assertStatus(422);
        $a->postJson('/api/admin/push-templates', array_merge($base, ['body' => str_repeat('x', 179)]))->assertStatus(422);
        $a->postJson('/api/admin/push-templates', array_merge($base, ['title' => '<script>alert(1)</script>']))->assertStatus(422);
        $a->postJson('/api/admin/push-templates', array_merge($base, ['body' => '<b>Hi</b>']))->assertStatus(422);
        $a->postJson('/api/admin/push-templates', array_merge($base, ['name' => '']))->assertStatus(422);
        $created = $a->postJson('/api/admin/push-templates', $base)->assertCreated();
        $id = $created->json('data.id');
        $a->patchJson("/api/admin/push-templates/{$id}", ['title' => str_repeat('y', 66)])->assertStatus(422);
        $this->actingAs($this->user, 'sanctum')->patchJson("/api/admin/push-templates/{$id}", ['title' => 'No'])->assertForbidden();
        $this->actingAs($this->user, 'sanctum')->deleteJson("/api/admin/push-templates/{$id}")->assertForbidden();
        $this->actingAs($this->admin, 'sanctum')->deleteJson("/api/admin/push-templates/{$id}")->assertNoContent();
    }
    public function test_send_test_validation(): void
    {
        $a = $this->actingAs($this->admin, 'sanctum');
        $a->postJson('/api/admin/push-templates/send-test',
            ['user_id' => '00000000-0000-4000-8000-000000000000'])->assertStatus(404);
        $a->postJson('/api/admin/push-templates/send-test',
            ['user_id' => $this->user->id, 'title' => str_repeat('x', 66)])->assertStatus(422);
        $a->postJson('/api/admin/push-templates/send-test',
            ['user_id' => $this->user->id, 'body' => '<script>x</script>'])->assertStatus(422);
        $a->postJson('/api/admin/push-templates/send-test',
            ['user_id' => $this->user->id, 'variables' => ['k' => ['nested']]])->assertStatus(422);
        $a->postJson('/api/admin/push-templates/send-test', ['user_id' => $this->user->id])->assertStatus(202);
    }
    public function test_preferences_own_only(): void
    {
        $this->actingAs($this->user, 'sanctum')->putJson('/api/push-notifications/preferences',
            ['push_promotional_offers' => false])->assertOk();
        $this->actingAs($this->user, 'sanctum')->putJson('/api/push-notifications/preferences',
            ['user_id' => $this->other->id, 'push_promotional_offers' => true])->assertStatus(422);
        $this->actingAs($this->user, 'sanctum')->putJson('/api/push-notifications/preferences',
            ['push_promotional_offers' => 'yes-please'])->assertStatus(422);
    }
    public function test_rate_limits(): void
    {
        $u = $this->actingAs($this->user, 'sanctum');
        for ($i = 0; $i < 10; $i++) {
            $u->postJson('/api/notifications/device-tokens',
                ['token' => 'tok-' . $i, 'provider' => 'fcm', 'device_type' => 'web'])->assertCreated();
        }
        $u->postJson('/api/notifications/device-tokens',
            ['token' => 'tok-11', 'provider' => 'fcm', 'device_type' => 'web'])->assertStatus(429);
        $a = $this->actingAs($this->admin, 'sanctum');
        for ($i = 0; $i < 5; $i++) {
            $a->postJson('/api/admin/push-templates/send-test',
                ['user_id' => $this->user->id, 'title' => 'T' . $i, 'idempotency_key' => 'k' . $i])->assertStatus(202);
        }
        $a->postJson('/api/admin/push-templates/send-test',
            ['user_id' => $this->user->id, 'title' => 'T6', 'idempotency_key' => 'k6'])->assertStatus(429);
        $v = $this->actingAs($this->other, 'sanctum');
        for ($i = 0; $i < 10; $i++) {
            $v->putJson('/api/push-notifications/preferences', ['push_event_reminder' => true])->assertOk();
        }
        $v->putJson('/api/push-notifications/preferences', ['push_event_reminder' => true])->assertStatus(429);
    }
}

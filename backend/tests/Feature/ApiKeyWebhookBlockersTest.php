<?php

namespace Tests\Feature;

use App\Models\ApiKey;
use App\Models\Organizer;
use App\Models\User;
use App\Models\Webhook;
use App\Models\WebhookDeliveryLog;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Validation\ValidationException;
use Tests\TestCase;

class ApiKeyWebhookBlockersTest extends TestCase
{
    use RefreshDatabase;

    public function test_secret_encrypted_at_rest_hidden_and_returned_once(): void
    {
        $organizer = Organizer::factory()->create();
        $user = User::factory()->create();
        $organizer->update(['user_id' => $user->id]);
        $role = \App\Models\Role::firstOrCreate(['name' => 'organizer']);
        $user->update(['role_id' => $role->id]);

        $response = $this->actingAs($user, 'sanctum')->postJson('/api/developer/webhooks', [
            'url' => 'https://93.184.216.34/hook',
            'subscribedEvents' => ['order.created'],
        ])->assertStatus(201);

        $secret = $response->json('secret');
        $this->assertNotEmpty($secret);
        $raw = DB::table('webhooks')->value('secret');
        $this->assertNotSame($secret, $raw);
        $this->assertStringNotContainsString($secret, $raw);

        $webhook = Webhook::first();
        $this->assertSame($secret, $webhook->secret);
        $this->assertArrayNotHasKey('secret', $webhook->toArray());

        $this->actingAs($user, 'sanctum')->getJson('/api/developer/webhooks')
            ->assertOk()
            ->assertJsonMissing(['secret' => $secret]);

        // Rotate: new secret once, old no longer verifies.
        $rotated = $this->actingAs($user, 'sanctum')
            ->postJson("/api/developer/webhooks/{$webhook->id}/rotate-secret")
            ->assertOk()->json('secret');
        $this->assertNotSame($secret, $rotated);
        $this->assertSame($rotated, $webhook->fresh()->secret);
    }

    public function test_rotate_returns_usable_raw_key_and_revokes_old(): void
    {
        $organizer = Organizer::factory()->create();
        [$key, $raw] = ApiKey::createKey('k', (string) $organizer->id, ['events:read'], now()->addDays(30));
        $this->assertMatchesRegularExpression('/^[^|]{8}\|[^|]{40}$/', $raw);

        [$newKey, $newRaw] = $key->rotate();

        $this->assertTrue($key->fresh()->isRevoked());
        $this->assertFalse($key->fresh()->checkKey($raw));
        $this->assertTrue($newKey->checkKey($newRaw));
        $this->assertSame($newKey->id, ApiKey::findByRawKey($newRaw)?->id);
        $this->assertNull(ApiKey::findByRawKey($raw));
        // Remaining lifetime preserved (~30 days, not already-expired copy).
        $this->assertTrue($newKey->expires_at->gt(now()->addDays(29)));
    }

    public function test_hash_index_hidden_unique_and_bcrypt_verified(): void
    {
        $organizer = Organizer::factory()->create();
        [$key, $raw] = ApiKey::createKey('k', (string) $organizer->id, ['events:read']);
        $this->assertArrayNotHasKey('key_hash_index', $key->toArray());
        $this->assertArrayNotHasKey('hashed_key', $key->toArray());

        // Tampered bcrypt hash: index matches but verification must fail.
        DB::table('api_keys')->where('id', $key->id)
            ->update(['hashed_key' => Hash::make('something-else')]);
        $this->assertNull(ApiKey::findByRawKey($raw));

        // Unique index enforced.
        $this->expectException(\Illuminate\Database\QueryException::class);
        DB::table('api_keys')->insert([
            'organizer_id' => $organizer->id, 'name' => 'dupe', 'key_prefix' => 'x',
            'hashed_key' => Hash::make('y'), 'key_hash_index' => hash('sha256', $raw),
            'scopes' => '[]', 'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    public function test_model_validation_rejects_bogus_values_and_reassignment(): void
    {
        $organizer = Organizer::factory()->create();
        $other = Organizer::factory()->create();

        foreach ([
            fn () => ApiKey::createKey('k', (string) $organizer->id, ['admin:*']),
            fn () => ApiKey::createKey('k', (string) $organizer->id, ['events:write']),
            fn () => Webhook::factory()->for($organizer)->create(['status' => 'banana']),
            fn () => Webhook::factory()->for($organizer)->create(['subscribed_events' => ['nope.event']]),
            fn () => Webhook::factory()->for($organizer)->create(['url' => 'https://127.0.0.1/hook']),
            fn () => WebhookDeliveryLog::factory()->create(['status' => 'banana']),
        ] as $attempt) {
            try {
                $attempt();
                $this->fail('Expected ValidationException');
            } catch (ValidationException) {
                $this->addToAssertionCount(1);
            }
        }

        $webhook = Webhook::factory()->for($organizer)->create();
        try {
            $webhook->update(['organizer_id' => $other->id]);
            $this->fail('Expected reassignment block');
        } catch (ValidationException) {
            $this->addToAssertionCount(1);
        }

        [$key] = ApiKey::createKey('k', (string) $organizer->id, ['events:read']);
        try {
            $key->update(['organizer_id' => $other->id]);
            $this->fail('Expected reassignment block');
        } catch (ValidationException) {
            $this->addToAssertionCount(1);
        }

        // Credential fields are not mass-assignable.
        $webhook->refresh();
        $webhook->update(['secret' => 'attacker', 'failure_count' => 999]);
        $this->assertNotSame('attacker', $webhook->fresh()->secret);
        $this->assertSame(0, $webhook->fresh()->failure_count);
    }

    public function test_ownership_relations_and_factories(): void
    {
        $organizer = Organizer::factory()->create();
        $webhook = Webhook::factory()->for($organizer)->create();
        $log = WebhookDeliveryLog::factory()->for($webhook)->create();
        $key = ApiKey::factory()->for($organizer)->create();

        $this->assertSame($organizer->id, $webhook->organizer->id);
        $this->assertTrue($organizer->webhooks->contains($webhook));
        $this->assertTrue($organizer->apiKeys->contains($key));
        $this->assertSame($webhook->id, $log->webhook->id);
        $this->assertSame($log->id, $webhook->latestDelivery->id);
        $this->assertSame(1.0, $webhook->successRate());
        $this->assertNotNull($key->key_hash_index);
        $this->assertMatchesRegularExpression('/^[^|]{8}$/', $key->key_prefix);

        $user = User::find($organizer->user_id) ?? User::factory()->create();
        $organizer->update(['user_id' => $user->id]);
        $this->assertTrue($user->fresh()->webhooks->contains($webhook));
    }

    public function test_delivery_log_defaults_caps_and_grouped_query(): void
    {
        $webhook = Webhook::factory()->create();
        $log = WebhookDeliveryLog::create([
            'webhook_id' => $webhook->id,
            'event' => 'order.created',
            'payload' => ['x' => 1],
            'status' => 'success',
            'response_body' => str_repeat('a', 200000),
        ]);
        $this->assertNotNull($log->created_at);
        $this->assertNotNull($log->event_id);
        $this->assertLessThanOrEqual(8192, strlen($log->fresh()->response_body));

        $grouped = WebhookDeliveryLog::groupedByEvent()->get();
        $this->assertSame(1, (int) $grouped->first()->success_count);
        $sql = WebhookDeliveryLog::groupedByEvent()->toSql();
        $this->assertStringNotContainsString('"success"', $sql);

        $this->assertFalse($webhook->isHttpError(200));
        $this->assertTrue($webhook->isHttpError(500));
    }

    public function test_soft_delete_preserves_delivery_history(): void
    {
        $webhook = Webhook::factory()->create();
        WebhookDeliveryLog::factory()->for($webhook)->create();
        $webhook->delete();
        $this->assertSoftDeleted('webhooks', ['id' => $webhook->id]);
        $this->assertSame(1, WebhookDeliveryLog::count());
        $this->assertSame($webhook->id, WebhookDeliveryLog::first()->webhook->id);
    }

    public function test_check_key_respects_revoked_and_expired_and_has_scope(): void
    {
        $organizer = Organizer::factory()->create();
        [$key, $raw] = ApiKey::createKey('k', (string) $organizer->id, ['events:read']);
        $this->assertTrue($key->hasScope('events:read'));
        $this->assertFalse($key->hasScope('orders:read'));
        $key->revoke();
        $this->assertFalse($key->fresh()->checkKey($raw));

        [$expired, $expiredRaw] = ApiKey::createKey('k2', (string) $organizer->id, [], now()->subMinute());
        $this->assertFalse($expired->checkKey($expiredRaw));
    }
}

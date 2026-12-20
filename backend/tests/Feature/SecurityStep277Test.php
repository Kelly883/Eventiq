<?php
namespace Tests\Feature;
use App\Features\ApiKeys\Jobs\DeliverWebhookJob;
use App\Features\ApiKeys\Services\WebhookHttpClient;
use App\Features\Notifications\Models\InboxNotification;
use App\Models\ApiKey;
use App\Models\AuditLog;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Models\Webhook;
use App\Support\DnsResolver;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;
/** PRD 277: API keys / webhooks / developer access lockdown. */
class SecurityStep277Test extends TestCase
{
    use RefreshDatabase;
    protected function setUp(): void
    {
        parent::setUp();
        $this->app->instance(DnsResolver::class, new class extends DnsResolver {
            public function resolveAll(string $host): array
            { return $host === 'example.com' ? ['93.184.216.34'] : []; }
        });
    }
    private function organizerUser(): array
    {
        $role = Role::firstOrCreate(['name'=>'organizer']);
        $user = User::factory()->create(['role'=>'organizer','role_id'=>$role->id,'status'=>'active']);
        $organizer = Organizer::factory()->for($user)->create();
        return [$user,$organizer];
    }
    public function test_legacy_organizer_api_keys_alias_requires_organizer_role(): void
    {
        // Attendee who happens to have an organizer profile row must
        // not bypass role:organizer via the legacy alias.
        $role = Role::firstOrCreate(['name'=>'attendee']);
        $user = User::factory()->create(['role'=>'attendee','role_id'=>$role->id,'status'=>'active']);
        Organizer::factory()->for($user)->create();
        $this->getJson('/api/developer/api-keys')->assertUnauthorized();
        $this->getJson('/api/developer/webhooks')->assertUnauthorized();
        $this->getJson('/api/developer/api-logs')->assertUnauthorized();
        $this->actingAs($user,'sanctum')->getJson('/api/organizer/api-keys')->assertForbidden();
        $this->actingAs($user,'sanctum')->postJson('/api/organizer/api-keys',
            ['name'=>'x','scopes'=>['events:read']])->assertForbidden();
    }
    public function test_revoked_and_scopeless_keys_rejected_and_calls_audited(): void
    {
        [$user,$organizer] = $this->organizerUser();
        [$key,$raw] = ApiKey::createKey('k',(string)$organizer->id,['orders:read']);
        // Missing events:read scope -> 403 on /v1/events.
        $this->withHeader('Authorization',"Bearer {$raw}")
            ->getJson('/api/v1/events')->assertForbidden();
        $this->assertTrue(AuditLog::where('action','api_call')
            ->where('target_id',$key->id)->whereNotNull('ip_address')->exists());
        // Revoked -> 401, record preserved with revoked_at.
        $this->defaultHeaders = [];
        $this->actingAs($user,'sanctum')->deleteJson("/api/developer/api-keys/{$key->id}")->assertNoContent();
        $this->assertNotNull($key->fresh()->revoked_at);
        $this->withHeader('Authorization',"Bearer {$raw}")
            ->getJson('/api/v1/events')->assertUnauthorized();
        $this->defaultHeaders = [];
        $this->getJson('/api/v1/events')->assertUnauthorized();
        // Raw key / hash never listed.
        $list = $this->actingAs($user,'sanctum')->getJson('/api/developer/api-keys')->assertOk();
        $this->assertStringNotContainsString($raw, $list->getContent());
        $this->assertStringNotContainsString('hashed_key', $list->getContent());
    }
    public function test_webhook_url_https_only_and_secret_never_listed(): void
    {
        [$user] = $this->organizerUser();
        foreach (['http://example.com/hook','https://localhost/hook','https://127.0.0.1/hook','https://10.0.0.5/hook'] as $url) {
            $this->actingAs($user,'sanctum')->postJson('/api/developer/webhooks',
                ['url'=>$url,'subscribedEvents'=>['order.created']])->assertStatus(422);
        }
        $created = $this->actingAs($user,'sanctum')->postJson('/api/developer/webhooks',
            ['url'=>'https://example.com/hook','subscribedEvents'=>['order.created']])->assertCreated();
        $secret = $created->json('secret');
        $this->assertNotEmpty($secret);
        $list = $this->actingAs($user,'sanctum')->getJson('/api/developer/webhooks')->assertOk();
        $this->assertStringNotContainsString($secret, $list->getContent());
        $this->assertTrue(AuditLog::where('action','webhook_created')->exists());
    }
    public function test_delivery_sends_webhook_signature_header_and_logs(): void
    {
        [, $organizer] = $this->organizerUser();
        $webhook = Webhook::factory()->for($organizer)->create([
            'url'=>'https://example.com/hook','status'=>'active',
            'subscribed_events'=>['order.created'],
        ]);
        $captured = null;
        $client = new class extends WebhookHttpClient {
            public ?array $headers = null; public ?string $body = null;
            public function post(string $url, string $body, array $headers, int $timeoutSeconds): array
            {
                $this->headers = $headers; $this->body = $body;
                return ['status'=>200,'body'=>'ok','error'=>null,'duration_ms'=>1];
            }
        };
        $eventId = (string) Str::uuid();
        (new DeliverWebhookJob($webhook->id,$eventId,'order.created',
            ['id'=>$eventId,'event'=>'order.created','data'=>[]],1))->handle($client);
        $this->assertArrayHasKey('X-Webhook-Signature', $client->headers ?? []);
        $expected = 'sha256='.hash_hmac('sha256',
            ($client->headers['X-Eventiq-Timestamp'] ?? '').'.'.$client->body,
            (string) $webhook->fresh()->secret);
        $this->assertSame($expected, $client->headers['X-Webhook-Signature']);
        $this->assertDatabaseHas('webhook_delivery_logs',[
            'webhook_id'=>$webhook->id,'status'=>'success','response_code'=>200]);
    }
    public function test_repeated_failures_disable_webhook_and_notify_organizer(): void
    {
        [$user,$organizer] = $this->organizerUser();
        $webhook = Webhook::factory()->for($organizer)->create([
            'url'=>'https://example.com/hook','status'=>'active','failure_count'=>4,
            'retry_policy'=>['max_attempts'=>5,'backoff_seconds'=>60,'max_failures'=>5],
        ]);
        $webhook->recordFailure('HTTP 500');
        $this->assertNotSame('active', $webhook->fresh()->status);
        $this->assertTrue(InboxNotification::where('user_id',$user->id)
            ->where('type','webhook_disabled')->exists());
    }
}

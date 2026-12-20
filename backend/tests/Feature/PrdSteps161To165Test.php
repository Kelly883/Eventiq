<?php

namespace Tests\Feature;

use App\Models\ApiKey;
use App\Models\AuditLog;
use App\Features\Payment\Models\PaymentMethod;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * PRD steps 161-165 regression tests (local hardening pass).
 * Step 161: nine developer/public API endpoints.
 * Step 162: seven payment endpoints (Paystack/Flutterwave deviation).
 */
class PrdSteps161To165Test extends TestCase
{
    use RefreshDatabase;

    private function makeOrganizerUser(): array
    {
        $role = Role::firstOrCreate(['name' => 'organizer']);
        $user = User::factory()->create(['role_id' => $role->id]);
        $organizer = Organizer::factory()->for($user)->create();

        return compact('user', 'organizer');
    }

    private function makeKey(Organizer $organizer, array $overrides = []): array
    {
        $rawKey = Str::random(8).'|'.Str::random(40);
        $apiKey = ApiKey::factory()->for($organizer)->create(array_merge([
            'key_prefix' => explode('|', $rawKey)[0],
            'hashed_key' => Hash::make($rawKey),
            'key_hash_index' => hash('sha256', $rawKey),
            'scopes' => ['events:read'],
        ], $overrides));

        return compact('apiKey', 'rawKey');
    }

    // ---- Step 161 ----

    public function test_step161_api_call_is_logged_and_visible_in_api_logs(): void
    {
        ['user' => $user, 'organizer' => $organizer] = $this->makeOrganizerUser();
        ['rawKey' => $rawKey] = $this->makeKey($organizer);
        Event::factory()->for($organizer)->create(['title' => 'Logged Event']);

        $this->withToken($rawKey)->getJson('/api/v1/events')->assertOk();

        $this->assertDatabaseHas('audit_logs', [
            'user_id' => $user->id,
            'action' => 'api_call',
            'status' => 'success',
        ]);

        // withToken() header persists; use a real user token for the portal call.
        $this->withToken($user->createToken('test')->plainTextToken)
            ->getJson('/api/developer/api-logs')
            ->assertOk()
            ->assertJsonPath('data.0.action', 'api_call')
            ->assertJsonPath('meta.total', 1);
    }

    public function test_step161_v1_events_excludes_drafts_and_foreign_organizer_filter(): void
    {
        ['organizer' => $organizer] = $this->makeOrganizerUser();
        ['rawKey' => $rawKey] = $this->makeKey($organizer);
        Event::factory()->for($organizer)->create(['title' => 'Published One']);
        Event::factory()->for($organizer)->create(['title' => 'Draft One', 'status' => 'draft']);
        $other = Organizer::factory()->create();
        Event::factory()->for($other)->create(['title' => 'Foreign One']);

        $this->withToken($rawKey)->getJson('/api/v1/events')
            ->assertOk()
            ->assertJsonFragment(['title' => 'Published One'])
            ->assertJsonMissing(['title' => 'Draft One'])
            ->assertJsonMissing(['title' => 'Foreign One']);

        $this->withToken($rawKey)->getJson('/api/v1/events?organizer_id='.$other->id)
            ->assertOk()
            ->assertJsonCount(0, 'data');
    }

    public function test_step161_create_key_requires_scopes_and_accepts_expires_at_alias(): void
    {
        ['user' => $user] = $this->makeOrganizerUser();

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/developer/api-keys', ['name' => 'No scopes', 'scopes' => []])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('scopes');

        $expires = now()->addDays(30)->toIso8601String();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/developer/api-keys', [
                'name' => 'Expiring',
                'scopes' => ['events:read'],
                'expiresAt' => $expires,
            ])
            ->assertCreated()
            ->assertJsonPath('api_key.name', 'Expiring');

        $this->assertNotNull(ApiKey::where('name', 'Expiring')->first()->expires_at);
    }

    public function test_step161_per_page_zero_is_clamped_not_500(): void
    {
        ['user' => $user, 'organizer' => $organizer] = $this->makeOrganizerUser();
        $this->makeKey($organizer);

        $this->actingAs($user, 'sanctum')
            ->getJson('/api/developer/api-keys?per_page=0')
            ->assertOk()
            ->assertJsonPath('meta.per_page', 1);
        $this->actingAs($user, 'sanctum')
            ->getJson('/api/developer/api-logs?per_page=-5')
            ->assertOk()
            ->assertJsonPath('meta.per_page', 1);
    }

    // ---- Step 162 (Paystack/Flutterwave deviation, no Stripe) ----

    public function test_step162_payment_method_flow_owner_scoped_and_idempotent(): void
    {
        $user = User::factory()->create();
        $other = User::factory()->create();
        $payload = [
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'sig_step162', 'last_four' => '4242',
        ];

        $this->getJson('/api/user/payment-methods')->assertUnauthorized();
        $this->postJson('/api/user/payment-methods', $payload)->assertUnauthorized();

        $id = $this->actingAs($user, 'sanctum')
            ->postJson('/api/user/payment-methods', $payload)
            ->assertCreated()
            ->assertJsonPath('data.chargeable', false)
            ->json('data.id');

        // Duplicate add is idempotent, not a unique-index 500.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/user/payment-methods', $payload)
            ->assertCreated()
            ->assertJsonPath('data.id', $id);
        $this->assertSame(1, PaymentMethod::count());
        $this->assertFalse(PaymentMethod::first()->reusable);

        // Other user cannot see, set-default, or delete it.
        $this->actingAs($other, 'sanctum')->getJson('/api/user/payment-methods')
            ->assertOk()->assertJsonCount(0, 'data');
        $this->actingAs($other, 'sanctum')
            ->postJson("/api/user/payment-methods/{$id}/set-default")->assertNotFound();
        $this->actingAs($other, 'sanctum')
            ->deleteJson("/api/user/payment-methods/{$id}")->assertNotFound();

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/user/payment-methods/{$id}/set-default")
            ->assertOk()->assertJsonPath('isDefault', true);
        $this->actingAs($user, 'sanctum')
            ->deleteJson("/api/user/payment-methods/{$id}")->assertNoContent();
        $this->assertSoftDeleted('payment_methods', ['id' => $id]);
    }

    public function test_step162_gateway_webhooks_reject_bad_signatures(): void
    {
        $this->postJson('/api/payments/paystack/webhook', ['event' => 'charge.success'])
            ->assertUnauthorized();
        $this->withHeaders(['x-paystack-signature' => 'bogus'])
            ->postJson('/api/payments/paystack/webhook', ['event' => 'charge.success'])
            ->assertUnauthorized();
        $this->withHeaders(['verif-hash' => 'bogus'])
            ->postJson('/api/payments/flutterwave/webhook', ['event' => 'charge.completed'])
            ->assertUnauthorized();
    }

    public function test_step162_organizer_payment_settings_role_guarded(): void
    {
        $attendee = User::factory()->create();
        $this->actingAs($attendee, 'sanctum')
            ->getJson('/api/organizer/payment-settings')->assertForbidden();
        $this->actingAs($attendee, 'sanctum')
            ->getJson('/api/organizer/payout-methods')->assertForbidden();

        ['user' => $organizerUser] = $this->makeOrganizerUser();
        $this->actingAs($organizerUser, 'sanctum')
            ->getJson('/api/organizer/payment-settings')
            ->assertOk()
            ->assertJsonStructure(['paystackConnectStatus', 'flutterwaveConnectStatus']);
    }
}

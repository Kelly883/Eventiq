<?php
namespace Tests\Feature;
use App\Features\Payment\Models\PaymentMethod;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;
/** PRD 297: payment lockdown (Paystack/Flutterwave canonical routes, no Stripe). */
class SecurityStep297Test extends TestCase
{
    use RefreshDatabase;
    private function mk(string $role = 'attendee'): User
    {
        $u = User::factory()->create(['role' => $role, 'status' => 'active']);
        $u->roles()->attach(Role::firstOrCreate(['name' => $role], ['description' => $role]));
        return $u;
    }
    private function organizer(): User
    {
        $u = $this->mk('organizer');
        Organizer::factory()->create(['user_id' => $u->id]);
        return $u;
    }
    private function payload(array $over = []): array
    {
        return array_merge([
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'sig_' . Str::random(20),
            'brand' => 'visa', 'last_four' => '4242', 'exp_month' => 12, 'exp_year' => 2030,
        ], $over);
    }
    public function test_auth_required_everywhere(): void
    {
        $id = (string) Str::uuid();
        $this->getJson('/api/user/payment-methods')->assertUnauthorized();
        $this->postJson('/api/user/payment-methods', $this->payload())->assertUnauthorized();
        $this->getJson("/api/user/payment-methods/{$id}")->assertUnauthorized();
        $this->putJson("/api/user/payment-methods/{$id}", ['brand' => 'visa'])->assertUnauthorized();
        $this->deleteJson("/api/user/payment-methods/{$id}")->assertUnauthorized();
        $this->postJson("/api/user/payment-methods/{$id}/set-default")->assertUnauthorized();
        $this->getJson('/api/organizer/payment-settings')->assertUnauthorized();
        $this->getJson('/api/organizer/payout-methods')->assertUnauthorized();
        $this->withHeader('Authorization', 'Bearer fake-token-297')
            ->getJson('/api/user/payment-methods')->assertUnauthorized();
    }
    public function test_ownership_and_organizer_gate(): void
    {
        $a = $this->mk(); $b = $this->mk();
        $method = PaymentMethod::factory()->create(['user_id' => $a->id]);
        $other = $this->actingAs($b, 'sanctum');
        $other->getJson('/api/user/payment-methods')->assertOk()->assertJsonPath('data', []);
        $other->getJson("/api/user/payment-methods/{$method->id}")->assertNotFound();
        $other->putJson("/api/user/payment-methods/{$method->id}", ['brand' => 'mc'])->assertNotFound();
        $other->deleteJson("/api/user/payment-methods/{$method->id}")->assertNotFound();
        $other->postJson("/api/user/payment-methods/{$method->id}/set-default")->assertNotFound();
        $this->assertNull($method->fresh()->deleted_at);
        // Non-organizer cannot reach organizer connect/settings surface.
        $other->getJson('/api/organizer/payment-settings')->assertForbidden();
        $other->getJson('/api/organizer/payout-methods')->assertForbidden();
        $this->actingAs($this->organizer(), 'sanctum')
            ->getJson('/api/organizer/payment-settings')->assertOk();
    }
    public function test_raw_card_data_and_smuggled_fields_rejected(): void
    {
        $u = $this->actingAs($this->mk(), 'sanctum');
        foreach ([
            ['card_number' => '4242424242424242'],
            ['cvv' => '123'],
            ['user_id' => (string) Str::uuid()],
            ['reusable' => true],
            ['authorization_token' => 'AUTH_smuggled'],
            ['status' => 'active'],
        ] as $smuggled) {
            $u->postJson('/api/user/payment-methods', $this->payload($smuggled))->assertStatus(422);
        }
        $this->assertSame(0, PaymentMethod::count());
    }
    public function test_pan_as_token_and_bad_last_four_rejected(): void
    {
        $u = $this->actingAs($this->mk(), 'sanctum');
        // A raw PAN must never be stored as the "gateway id".
        $u->postJson('/api/user/payment-methods',
            $this->payload(['gateway_payment_method_id' => '4242 4242 4242 4242']))->assertStatus(422);
        $u->postJson('/api/user/payment-methods',
            $this->payload(['gateway_payment_method_id' => '4242424242424242']))->assertStatus(422);
        $u->postJson('/api/user/payment-methods',
            $this->payload(['last_four' => 'abcd']))->assertStatus(422);
        $u->postJson('/api/user/payment-methods',
            $this->payload(['account_number_last4' => '12ab']))->assertStatus(422);
        $this->assertSame(0, PaymentMethod::count());
    }
    public function test_store_never_echoes_token_and_is_not_chargeable(): void
    {
        $u = $this->mk();
        $resp = $this->actingAs($u, 'sanctum')
            ->postJson('/api/user/payment-methods', $this->payload())->assertCreated();
        $this->assertStringNotContainsString('gateway_payment_method_id', $resp->getContent());
        $this->assertStringNotContainsString('authorization_token', $resp->getContent());
        $resp->assertJsonPath('data.reusable', false)->assertJsonPath('data.chargeable', false);
        // Update cannot re-point identity or smuggle ownership/reusability.
        $id = $resp->json('data.id');
        $a = $this->actingAs($u, 'sanctum');
        $a->putJson("/api/user/payment-methods/{$id}", ['gateway_payment_method_id' => 'sig_other'])->assertStatus(422);
        $a->putJson("/api/user/payment-methods/{$id}", ['reusable' => true])->assertStatus(422);
        $a->putJson("/api/user/payment-methods/{$id}", ['user_id' => (string) Str::uuid()])->assertStatus(422);
        $a->putJson("/api/user/payment-methods/{$id}", ['last_four' => 'wxyz'])->assertStatus(422);
    }
    public function test_webhooks_reject_bad_signatures(): void
    {
        $this->postJson('/api/payments/paystack/webhook', ['event' => 'charge.success'])
            ->assertUnauthorized();
        $this->withHeader('x-paystack-signature', 'deadbeef')
            ->postJson('/api/payments/paystack/webhook', ['event' => 'charge.success'])
            ->assertUnauthorized();
        $this->postJson('/api/payments/flutterwave/webhook', ['event' => 'charge.completed'])
            ->assertUnauthorized();
        $this->withHeader('verif-hash', 'wrong-hash')
            ->postJson('/api/payments/flutterwave/webhook', ['event' => 'charge.completed'])
            ->assertUnauthorized();
    }
    public function test_list_rate_limit_30(): void
    {
        $u = $this->actingAs($this->mk(), 'sanctum');
        for ($i = 0; $i < 30; $i++) {
            $u->getJson('/api/user/payment-methods')->assertOk();
        }
        $u->getJson('/api/user/payment-methods')->assertStatus(429);
    }
    public function test_write_rate_limits(): void
    {
        $u = $this->actingAs($this->mk(), 'sanctum');
        for ($i = 0; $i < 10; $i++) {
            $u->postJson('/api/user/payment-methods', $this->payload())->assertCreated();
        }
        $u->postJson('/api/user/payment-methods', $this->payload())->assertStatus(429);

        $owner = $this->mk();
        $methods = PaymentMethod::factory()->count(11)->create(['user_id' => $owner->id]);
        $d = $this->actingAs($owner, 'sanctum');
        foreach ($methods->take(10) as $m) {
            $d->deleteJson("/api/user/payment-methods/{$m->id}")->assertNoContent();
        }
        $d->deleteJson("/api/user/payment-methods/{$methods->last()->id}")->assertStatus(429);
    }
    public function test_set_default_rate_limit_20_and_settings_5(): void
    {
        $owner = $this->mk();
        $m = PaymentMethod::factory()->create(['user_id' => $owner->id]);
        $u = $this->actingAs($owner, 'sanctum');
        for ($i = 0; $i < 20; $i++) {
            $u->postJson("/api/user/payment-methods/{$m->id}/set-default")->assertOk();
        }
        $u->postJson("/api/user/payment-methods/{$m->id}/set-default")->assertStatus(429);

        $org = $this->actingAs($this->organizer(), 'sanctum');
        for ($i = 0; $i < 5; $i++) {
            $org->getJson('/api/organizer/payment-settings')->assertOk();
        }
        $org->getJson('/api/organizer/payment-settings')->assertStatus(429);
    }
    public function test_index_ordering_is_deterministic(): void
    {
        // Flaky-ordering guard: same-second rows must sort default-first,
        // then newest, with a stable tie-break (never DB-arbitrary).
        $u = $this->mk();
        $old = PaymentMethod::factory()->create(['user_id' => $u->id, 'created_at' => now()->subHour()]);
        $new = PaymentMethod::factory()->create(['user_id' => $u->id, 'created_at' => now()]);
        $def = PaymentMethod::factory()->create(['user_id' => $u->id, 'is_default' => true,
            'created_at' => now()->subDay()]);
        $ids = collect($this->actingAs($u, 'sanctum')->getJson('/api/user/payment-methods')
            ->assertOk()->json('data'))->pluck('id')->all();
        $this->assertSame([$def->id, $new->id, $old->id], $ids);
    }
}

<?php

namespace Tests\Feature;

use App\Features\Payment\Models\PaymentMethod;
use App\Models\Organizer;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class PaymentMethodBlockersTest extends TestCase
{
    use RefreshDatabase;

    public function test_billing_fields_persist_and_user_id_not_mass_assignable(): void
    {
        $user = User::factory()->create();
        Sanctum::actingAs($user);

        $this->postJson('/api/user/payment-methods', [
            'gateway' => 'paystack',
            'type' => 'card',
            'gateway_payment_method_id' => 'sig_abc',
            'last_four' => '4242',
            'billing_name' => 'Ada Lovelace',
            'billing_email' => 'ada@example.com',
            'billing_country' => 'NG',
            'expires_at' => now()->addYear()->toDateString(),
        ])->assertCreated();

        $method = PaymentMethod::first();
        $this->assertSame('Ada Lovelace', $method->billing_name);
        $this->assertSame('NG', $method->billing_country);
        $this->assertNotNull($method->expires_at);

        $other = User::factory()->create();
        $method->fill(['user_id' => $other->id, 'id' => 'hacked']);
        $this->assertSame($user->id, $method->user_id);
        $this->assertNotSame('hacked', $method->id);
    }

    public function test_reassignment_blocked(): void
    {
        $method = PaymentMethod::factory()->create();
        $other = User::factory()->create();

        $this->expectException(ValidationException::class);
        $method->forceFill(['user_id' => $other->id])->save();
    }

    public function test_readd_after_soft_delete_restores(): void
    {
        $user = User::factory()->create();
        Sanctum::actingAs($user);
        $payload = [
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'sig_reuse', 'last_four' => '4242',
        ];

        $id = $this->postJson('/api/user/payment-methods', $payload)->assertCreated()->json('data.id');
        $this->deleteJson("/api/user/payment-methods/{$id}")->assertNoContent();
        $this->postJson('/api/user/payment-methods', $payload)->assertCreated();

        $this->assertSame(1, PaymentMethod::withTrashed()->count());
        $this->assertNull(PaymentMethod::first()->deleted_at);
    }

    public function test_deleting_default_promotes_sibling_and_one_default_constraint(): void
    {
        $user = User::factory()->create();
        $first = PaymentMethod::factory()->for($user)->default()->create();
        $second = PaymentMethod::factory()->for($user)->create();

        $first->delete();
        $this->assertTrue($second->fresh()->is_default);

        // DB-level: two active defaults on same gateway rejected.
        $third = PaymentMethod::factory()->for($user)->create();
        $this->expectException(\Illuminate\Database\QueryException::class);
        DB::table('payment_methods')->where('id', $third->id)->update(['is_default' => true]);
    }

    public function test_set_default_atomic_and_user_default_deterministic(): void
    {
        $user = User::factory()->create();
        $paystack = PaymentMethod::factory()->for($user)->default()->create();
        $flutterwave = PaymentMethod::factory()->for($user)->flutterwave()->default()->create();

        // Per-gateway defaults coexist; resolution is deterministic.
        $this->assertSame($paystack->id, $user->fresh()->getDefaultPaymentMethod()->id);

        $flutterwave->setDefault();
        $user = $user->fresh();
        $this->assertSame($flutterwave->id, $user->getDefaultPaymentMethod()->id);
        $this->assertSame('flutterwave', $user->default_payment_gateway);
        $this->assertTrue($paystack->fresh()->is_default); // other gateway untouched
    }

    public function test_expiry_end_of_month_boundary(): void
    {
        $this->travelTo('2026-11-30 23:59:00');
        $method = PaymentMethod::factory()->make(['exp_month' => 11, 'exp_year' => 2026]);
        $this->assertFalse($method->isExpired());

        $this->travelTo('2026-12-01 00:01:00');
        $this->assertTrue($method->isExpired());
    }

    public function test_model_validation_pan_guard_and_exp_month(): void
    {
        foreach ([
            ['exp_month' => 99],
            ['last_four' => '4242424242424242'],
            ['details' => ['card_number' => '4242424242424242']],
            ['details' => ['nested' => ['cvc' => '123']]],
            ['details' => ['note' => '4242 4242 4242 4242']],
        ] as $bad) {
            try {
                PaymentMethod::factory()->create($bad);
                $this->fail('Expected ValidationException for ' . json_encode($bad));
            } catch (ValidationException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function test_authorization_token_encrypted_and_hidden(): void
    {
        $method = PaymentMethod::factory()->create(['authorization_token' => 'AUTH_SECRET_123']);

        $raw = DB::table('payment_methods')->where('id', $method->id)->value('authorization_token');
        $this->assertNotSame('AUTH_SECRET_123', $raw);
        $this->assertSame('AUTH_SECRET_123', $method->fresh()->authorization_token);
        $this->assertArrayNotHasKey('authorization_token', $method->toArray());
    }

    public function test_organizer_connect_status_validation_hidden_and_connected_requires_code(): void
    {
        $organizer = Organizer::factory()->create([
            'paystack_connect_status' => 'enabled',
            'paystack_subaccount_code' => null,
            'paystack_recipient_code' => 'RCP_SECRET',
        ]);
        $this->assertFalse($organizer->isPaystackConnected());
        $this->assertSame('pending', $organizer->getPaystackConnectionStatus());
        $this->assertArrayNotHasKey('paystack_recipient_code', $organizer->toArray());

        $organizer->forceFill(['paystack_subaccount_code' => 'SUB_1'])->save();
        $this->assertTrue($organizer->fresh()->isPaystackConnected());

        $this->expectException(ValidationException::class);
        $organizer->forceFill(['paystack_connect_status' => 'banana'])->save();
    }

    public function test_factory_and_chargeable_scope(): void
    {
        $user = User::factory()->create();
        PaymentMethod::factory()->for($user)->create();
        PaymentMethod::factory()->for($user)->nonReusable()->create();
        PaymentMethod::factory()->for($user)->revoked()->create();

        $this->assertSame(1, PaymentMethod::chargeable()->count());
        $this->assertNotNull(PaymentMethod::first()->displayLabel());
    }
}

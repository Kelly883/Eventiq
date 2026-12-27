<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payment\Services\PaymentMethodCaptureService;
use App\Features\Payment\Services\SavedPaymentMethodChargeService;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Illuminate\Validation\ValidationException;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class SavedMethodChargeTest extends TestCase
{
    use RefreshDatabase;

    private function service(): SavedPaymentMethodChargeService
    {
        return app(SavedPaymentMethodChargeService::class);
    }

    public function test_paystack_charge_success_and_idempotency(): void
    {
        Http::fake(['api.paystack.co/*' => Http::response([
            'status' => true, 'message' => 'Charge attempted',
            'data' => ['id' => 123, 'status' => 'success', 'reference' => 'ref_1', 'amount' => 500000, 'currency' => 'NGN'],
        ])]);
        $user = User::factory()->create();
        $method = PaymentMethod::factory()->for($user)->create();

        $result = $this->service()->charge($user, $method, 500000, 'NGN', 'ref_1');
        $this->assertSame('success', $result['status']);
        $this->assertSame($method->id, $result['payment']->payment_method_id);
        $this->assertNotNull($method->fresh()->last_used_at);
        $this->assertDatabaseHas('audit_logs', ['action' => 'payment_method_charged']);

        $again = $this->service()->charge($user, $method, 500000, 'NGN', 'ref_1');
        $this->assertTrue($again['idempotent']);
        Http::assertSentCount(1);
        $this->assertSame(1, Payment::count());
    }

    public function test_paystack_requires_action_otp(): void
    {
        Http::fake(['api.paystack.co/*' => Http::response([
            'status' => true, 'message' => 'Please enter OTP',
            'data' => ['status' => 'send_otp', 'reference' => 'ref_otp'],
        ])]);
        $user = User::factory()->create();
        $method = PaymentMethod::factory()->for($user)->create();

        $result = $this->service()->charge($user, $method, 10000, 'NGN', 'ref_otp');
        $this->assertSame('requires_action', $result['status']);
        $this->assertTrue($result['requires_action']);
        $this->assertSame('send_otp', $result['action']['type']);
        $this->assertSame('pending', $result['payment']->status->value);
    }

    public function test_flutterwave_charge_success_and_failure_revokes(): void
    {
        Http::fake(['api.flutterwave.com/*' => Http::sequence()
            ->push(['status' => 'success', 'message' => 'ok', 'data' => ['id' => 9, 'status' => 'successful', 'tx_ref' => 'flw_1', 'amount' => 2500, 'currency' => 'NGN']])
            ->push(['status' => 'error', 'message' => 'Invalid token', 'data' => ['status' => 'failed']]),
        ]);
        $user = User::factory()->create();
        $method = PaymentMethod::factory()->for($user)->flutterwave()->create();

        $ok = $this->service()->charge($user, $method, 250000, 'NGN', 'flw_1');
        $this->assertSame('success', $ok['status']);

        $bad = $this->service()->charge($user, $method->fresh(), 250000, 'NGN', 'flw_2');
        $this->assertSame('failed', $bad['status']);
        $this->assertSame('revoked', $method->fresh()->status->value);
    }

    public function test_ownership_non_reusable_and_expired_rejected_without_gateway_call(): void
    {
        Http::fake();
        $user = User::factory()->create();
        $other = User::factory()->create();

        foreach ([
            PaymentMethod::factory()->for($other)->create(),
            PaymentMethod::factory()->for($user)->nonReusable()->create(),
            PaymentMethod::factory()->for($user)->expired()->create(),
            PaymentMethod::factory()->for($user)->revoked()->create(),
        ] as $method) {
            try {
                $this->service()->charge($user, $method, 10000, 'NGN', 'ref_' . $method->id);
                $this->fail('Expected rejection');
            } catch (ValidationException) {
                $this->addToAssertionCount(1);
            }
        }
        Http::assertNothingSent();
    }

    public function test_capture_paystack_reusable_authorization_upserts(): void
    {
        $user = User::factory()->create();
        $verification = ['data' => [
            'currency' => 'NGN',
            'customer' => ['customer_code' => 'CUS_1'],
            'authorization' => [
                'authorization_code' => 'AUTH_capture_1', 'reusable' => true,
                'signature' => 'SIG_1', 'last4' => '4242', 'exp_month' => '12',
                'exp_year' => '2030', 'card_type' => 'visa debit', 'bank' => 'Test Bank',
                'country_code' => 'NG', 'account_name' => 'Ada',
            ],
        ]];

        $capture = app(PaymentMethodCaptureService::class);
        $method = $capture->capture($user, 'paystack', $verification);
        $this->assertNotNull($method);
        $this->assertTrue($method->reusable);
        $this->assertTrue($method->is_default);
        $this->assertSame('AUTH_capture_1', $method->authorization_token);
        $this->assertSame('SIG_1', $method->gateway_payment_method_id);

        $capture->capture($user, 'paystack', $verification);
        $this->assertSame(1, PaymentMethod::count());

        // Non-reusable authorization is not saved.
        $verification['data']['authorization']['reusable'] = false;
        $verification['data']['authorization']['signature'] = 'SIG_2';
        $this->assertNull($capture->capture($user, 'paystack', $verification));
        $this->assertSame(1, PaymentMethod::count());
    }

    public function test_capture_flutterwave_card_token(): void
    {
        $user = User::factory()->create();
        $method = app(PaymentMethodCaptureService::class)->capture($user, 'flutterwave', ['data' => [
            'currency' => 'NGN',
            'customer' => ['id' => 42],
            'card' => [
                'token' => 'flw_tok_capture', 'last_4digits' => '1881',
                'first_6digits' => '539983', 'expiry' => '09/28',
                'type' => 'MASTERCARD', 'issuer' => 'Test Bank', 'country' => 'NG',
            ],
        ]]);

        $this->assertNotNull($method);
        $this->assertSame('flw_tok_capture', $method->authorization_token);
        $this->assertSame(9, $method->exp_month);
        $this->assertSame(2028, $method->exp_year);
        $this->assertNotSame('flw_tok_capture', $method->gateway_payment_method_id);
    }

    public function test_checkout_with_saved_method_charges_order_total_and_issues_tickets(): void
    {
        // Real charge_authorization success shape, echoing the
        // reference/amount/currency we sent (fail-closed finalize).
        Http::fake(['api.paystack.co/*' => fn ($request) => Http::response([
            'status' => true, 'message' => 'ok',
            'data' => [
                'id' => 77, 'status' => 'success',
                'reference' => $request['reference'],
                'amount' => $request['amount'],
                'currency' => $request['currency'],
            ],
        ])]);
        $user = User::factory()->create(['emailVerified' => true]);
        $method = PaymentMethod::factory()->for($user)->create();
        $organizer = User::factory()->create();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->organizer()->create(['displayName' => $organizer->name])->id,
            'status' => 'published',
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'price' => 5000, 'quantity' => 10, 'sold_count' => 0,
        ]);
        Sanctum::actingAs($user);

        $response = $this->postJson('/api/checkout/create-payment-intent', [
            'event_id' => $event->id,
            'payment_method_id' => $method->id,
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 2]],
        ]);

        $response->assertOk()->assertJson(['charge_status' => 'success', 'saved_payment_method' => true]);
        $this->assertDatabaseHas('orders', ['id' => $response->json('order_id'), 'status' => 'completed']);
        $this->assertDatabaseCount('tickets', 2);
        Http::assertSent(fn ($request) => $request['amount'] === 1000000); // 2 x NGN 5,000 in kobo
    }

    public function test_checkout_saved_method_other_user_rejected(): void
    {
        Http::fake();
        $user = User::factory()->create();
        $method = PaymentMethod::factory()->create(); // someone else's
        $organizer = User::factory()->create();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->organizer()->create(['displayName' => $organizer->name])->id,
            'status' => 'published',
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'status' => 'published', 'price' => 1000, 'quantity' => 10, 'sold_count' => 0]);
        Sanctum::actingAs($user);

        $this->postJson('/api/checkout/create-payment-intent', [
            'event_id' => $event->id,
            'payment_method_id' => $method->id,
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
        ])->assertUnprocessable();
        Http::assertNothingSent();
    }
}

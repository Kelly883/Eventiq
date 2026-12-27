<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payment\Services\SavedPaymentMethodChargeService;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Http;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

class SavedMethodChargeActionTest extends TestCase
{
    use RefreshDatabase;

    private function pendingOtpPayment(User $user, ?Order $order = null): Payment
    {
        $method = PaymentMethod::factory()->for($user)->create();

        return Payment::create([
            'order_id' => $order?->id,
            'user_id' => $user->id,
            'event_id' => $order?->event_id,
            'payment_method_id' => $method->id,
            'payment_intent_id' => 'ref_otp_submit',
            'gateway_reference' => 'ref_otp_submit',
            'amount' => 5000,
            'currency' => 'NGN',
            'status' => 'pending',
            'gateway' => 'paystack',
            'payment_method' => 'card',
            'action_type' => 'send_otp',
        ]);
    }

    private function makeOrder(User $user): Order
    {
        $organizer = User::factory()->create();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->organizer()->create(['displayName' => $organizer->name])->id,
            'status' => 'published',
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'price' => 5000, 'quantity' => 10, 'sold_count' => 0,
        ]);
        $order = Order::create([
            'user_id' => $user->id, 'event_id' => $event->id, 'status' => 'pending',
            'total_amount' => 5000, 'currency' => 'NGN', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'ord_' . \Illuminate\Support\Str::uuid(),
        ]);
        $order->items()->create([
            'ticket_tier_id' => $tier->id, 'quantity' => 1, 'unit_price' => 5000,
        ]);

        return $order;
    }

    public function test_submit_otp_success_completes_order_and_issues_tickets(): void
    {
        Http::fake(['api.paystack.co/charge/submit_otp' => Http::response([
            'status' => true, 'message' => 'Charge successful',
            'data' => ['id' => 55, 'status' => 'success', 'reference' => 'ref_otp_submit', 'amount' => 500000, 'currency' => 'NGN'],
        ])]);
        $user = User::factory()->create(['emailVerified' => true]);
        $order = $this->makeOrder($user);
        $payment = $this->pendingOtpPayment($user, $order);
        Sanctum::actingAs($user);

        $this->postJson("/api/user/payment-methods/charges/{$payment->id}/submit-action", [
            'action_type' => 'send_otp', 'value' => '123456',
        ])->assertOk()->assertJson(['charge_status' => 'success', 'requires_action' => false]);

        $this->assertSame('success', $payment->fresh()->status->value);
        $this->assertNull($payment->fresh()->action_type);
        $this->assertSame('completed', $order->fresh()->status);
        $this->assertDatabaseCount('tickets', 1);
        // OTP never persisted anywhere on the payment.
        $this->assertStringNotContainsString('123456', json_encode($payment->fresh()->getAttributes()));
        Http::assertSent(fn ($r) => $r['otp'] === '123456' && $r['reference'] === 'ref_otp_submit');
    }

    public function test_submit_wrong_action_and_other_user_rejected_without_gateway_call(): void
    {
        Http::fake();
        $user = User::factory()->create(['emailVerified' => true]);
        $payment = $this->pendingOtpPayment($user);
        Sanctum::actingAs($user);
        $this->postJson("/api/user/payment-methods/charges/{$payment->id}/submit-action", [
            'action_type' => 'send_pin', 'value' => '0000',
        ])->assertUnprocessable();

        Sanctum::actingAs(User::factory()->create(['emailVerified' => true]));
        $this->postJson("/api/user/payment-methods/charges/{$payment->id}/submit-action", [
            'action_type' => 'send_otp', 'value' => '123456',
        ])->assertNotFound();
        Http::assertNothingSent();
    }

    public function test_submit_terminal_payment_is_idempotent_and_attempts_capped(): void
    {
        Http::fake();
        $user = User::factory()->create(['emailVerified' => true]);
        $payment = $this->pendingOtpPayment($user);
        $payment->update(['status' => 'success', 'action_type' => null]);
        Sanctum::actingAs($user);
        $this->postJson("/api/user/payment-methods/charges/{$payment->id}/submit-action", [
            'action_type' => 'send_otp', 'value' => '123456',
        ])->assertOk()->assertJson(['charge_status' => 'success', 'idempotent' => true]);

        $payment->update(['status' => 'pending', 'action_type' => 'send_otp',
            'action_attempts' => SavedPaymentMethodChargeService::MAX_ACTION_ATTEMPTS]);
        $this->postJson("/api/user/payment-methods/charges/{$payment->id}/submit-action", [
            'action_type' => 'send_otp', 'value' => '123456',
        ])->assertUnprocessable();
        Http::assertNothingSent();
    }

    public function test_submit_otp_failure_marks_payment_and_order_failed(): void
    {
        Http::fake(['api.paystack.co/*' => Http::response([
            'status' => true, 'message' => 'Invalid OTP',
            'data' => ['status' => 'failed', 'reference' => 'ref_otp_submit'],
        ])]);
        $user = User::factory()->create(['emailVerified' => true]);
        $order = $this->makeOrder($user);
        $payment = $this->pendingOtpPayment($user, $order);
        Sanctum::actingAs($user);

        $this->postJson("/api/user/payment-methods/charges/{$payment->id}/submit-action", [
            'action_type' => 'send_otp', 'value' => '999999',
        ])->assertStatus(402)->assertJson(['charge_status' => 'failed']);
        $this->assertSame('failed', $order->fresh()->status);
        $this->assertDatabaseCount('tickets', 0);
    }

    public function test_flutterwave_pending_poll_verifies_by_reference(): void
    {
        Http::fake(['api.flutterwave.com/v3/transactions/verify_by_reference*' => Http::response([
            'status' => 'success', 'message' => 'ok',
            'data' => ['id' => 91, 'status' => 'successful', 'amount' => 5000, 'currency' => 'NGN', 'tx_ref' => 'flw_pending_1'],
        ])]);
        $user = User::factory()->create(['emailVerified' => true]);
        $method = PaymentMethod::factory()->for($user)->flutterwave()->create();
        $payment = Payment::create([
            'user_id' => $user->id, 'payment_method_id' => $method->id,
            'payment_intent_id' => 'flw_pending_1', 'gateway_reference' => 'flw_pending_1',
            'amount' => 5000, 'currency' => 'NGN', 'status' => 'pending',
            'gateway' => 'flutterwave', 'payment_method' => 'card', 'action_type' => 'pending',
        ]);
        Sanctum::actingAs($user);

        $this->postJson("/api/user/payment-methods/charges/{$payment->id}/submit-action", [
            'action_type' => 'pending',
        ])->assertOk()->assertJson(['charge_status' => 'success']);
        $this->assertSame('success', $payment->fresh()->status->value);
    }

    public function test_already_paid_order_and_amount_mismatch_never_charge(): void
    {
        Http::fake();
        $user = User::factory()->create();
        $order = $this->makeOrder($user);
        $method = PaymentMethod::factory()->for($user)->create();
        Payment::create([
            'order_id' => $order->id, 'user_id' => $user->id,
            'payment_intent_id' => 'ref_paid', 'gateway_reference' => 'ref_paid',
            'amount' => 5000, 'currency' => 'NGN', 'status' => 'success', 'gateway' => 'paystack',
        ]);
        $order->update(['status' => 'completed']);
        $service = app(SavedPaymentMethodChargeService::class);

        $result = $service->charge($user, $method, 500000, 'NGN', 'ref_second_attempt', $order);
        $this->assertTrue($result['idempotent']);
        $this->assertSame('success', $result['status']);

        $order2 = $this->makeOrder($user);
        try {
            $service->charge($user, $method, 100, 'NGN', 'ref_wrong_amount', $order2);
            $this->fail('Expected amount mismatch rejection');
        } catch (\Illuminate\Validation\ValidationException) {
            $this->addToAssertionCount(1);
        }
        Http::assertNothingSent();
    }

    public function test_transport_error_stays_pending_not_failed(): void
    {
        Http::fake(fn () => throw new ConnectionException('timeout'));
        $user = User::factory()->create();
        $method = PaymentMethod::factory()->for($user)->create();

        $result = app(SavedPaymentMethodChargeService::class)
            ->charge($user, $method, 10000, 'NGN', 'ref_timeout');
        $this->assertSame('pending', $result['status']);
        $this->assertSame('pending', $result['payment']->status->value);
        $this->assertSame('gateway_error_unknown', $result['payment']->last_error);
    }

    public function test_reconcile_recovers_pending_saved_method_payment(): void
    {
        Http::fake(['api.flutterwave.com/v3/transactions/verify_by_reference*' => Http::response([
            'status' => 'success', 'message' => 'ok',
            'data' => ['id' => 92, 'status' => 'successful', 'amount' => 5000, 'currency' => 'NGN', 'tx_ref' => 'flw_reconcile_1',
                'card' => ['token' => 'flw_secret_token']],
        ])]);
        $user = User::factory()->create();
        $order = $this->makeOrder($user);
        $method = PaymentMethod::factory()->for($user)->flutterwave()->create();
        $payment = Payment::create([
            'order_id' => $order->id, 'user_id' => $user->id, 'event_id' => $order->event_id,
            'payment_method_id' => $method->id,
            'payment_intent_id' => 'flw_reconcile_1', 'gateway_reference' => 'flw_reconcile_1',
            'amount' => 5000, 'currency' => 'NGN', 'status' => 'pending',
            'gateway' => 'flutterwave', 'payment_method' => 'card', 'action_type' => 'pending',
        ]);

        Artisan::call('payments:reconcile', ['--hours' => 72, '--gateway' => 'flutterwave']);

        $this->assertSame('success', $payment->fresh()->status->value);
        $this->assertSame('completed', $order->fresh()->status);
        $this->assertDatabaseCount('tickets', 1);
        // Gateway secret from verification payload never persisted.
        $this->assertStringNotContainsString('flw_secret_token',
            json_encode(\Illuminate\Support\Facades\DB::table('audit_logs')->get()->all()));
    }

    public function test_smoke_command_refuses_live_keys(): void
    {
        config(['payment.gateways.paystack.secret_key' => 'sk_live_should_never_run']);
        Http::fake();
        $exit = Artisan::call('payments:saved-method-smoke', [
            '--gateway' => 'paystack', '--email' => 'test@example.com',
            '--authorization-code' => 'AUTH_test',
        ]);
        $this->assertSame(1, $exit);
        Http::assertNothingSent();
    }
}

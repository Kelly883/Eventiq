<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payment\Jobs\ProcessPaystackWebhookJob;
use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Features\Payment\Services\SavedPaymentMethodChargeService;
use App\Features\Payment\Support\GatewayResponseRedactor;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Regressions for the verified payment blockers: real refund/dispute
 * webhook shapes, token plaintext in gateway_response, declined
 * checkout retry trap, saved-charge refund_pending/interpret/
 * fail-closed/atomicity, and currency pass-through.
 */
class PaymentBlockersFixTest extends TestCase
{
    use MockeryPHPUnitIntegration;
    use RefreshDatabase;

    private function graph(string $gateway = 'paystack', array $orderAttrs = [], array $paymentAttrs = []): array
    {
        $user = User::factory()->create(['emailVerified' => true]);
        $event = Event::factory()->create(['currency' => 'NGN', 'status' => 'published']);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'price' => 5000, 'quantity' => 10, 'sold_count' => 1, 'currency' => 'NGN',
        ]);
        $reference = 'ref-' . Str::lower(Str::random(10));
        $order = Order::create(array_merge([
            'user_id' => $user->id, 'event_id' => $event->id, 'status' => 'completed',
            'total_amount' => 5000, 'subtotal' => 5000, 'currency' => 'NGN',
            'payment_gateway' => $gateway, 'payment_intent_id' => $reference,
            'gateway_transaction_id' => '123456',
        ], $orderAttrs));
        $order->items()->create([
            'ticket_tier_id' => $tier->id, 'quantity' => 1, 'unit_price' => 5000,
            'inventory_reserved' => true,
        ]);
        $payment = Payment::create(array_merge([
            'order_id' => $order->id, 'user_id' => $user->id, 'event_id' => $event->id,
            'payment_intent_id' => $reference, 'gateway_reference' => $reference,
            'gateway_transaction_id' => '123456',
            'amount' => 5000, 'currency' => 'NGN', 'status' => 'success', 'gateway' => $gateway,
        ], $paymentAttrs));
        $ticket = Ticket::factory()->create([
            'order_id' => $order->id, 'user_id' => $user->id, 'event_id' => $event->id,
            'ticket_tier_id' => $tier->id, 'status' => 'valid', 'attendee_email' => $user->email,
        ]);

        return compact('user', 'event', 'tier', 'order', 'payment', 'ticket');
    }

    public function test_flutterwave_refund_completed_by_tx_id_partial_then_duplicate_deduped(): void
    {
        Queue::fake();
        $g = $this->graph('flutterwave');
        $flw = Mockery::mock(FlutterwaveService::class);
        $flw->shouldReceive('verifyWebhookSignature')->twice()->andReturn(true);
        $flw->shouldReceive('verifyTransaction')->never();
        $this->app->instance(FlutterwaveService::class, $flw);

        // Real shape: no tx_ref, order found via tx_id; partial amount.
        $payload = [
            'event' => 'refund.completed',
            'data' => [
                'id' => 555, 'tx_id' => 123456, 'flw_ref' => 'FLW-REFUND-1',
                'amount_refunded' => 2000, 'status' => 'completed',
            ],
        ];
        $this->postJson('/api/webhooks/payment-provider', $payload, ['verif-hash' => 'valid'])->assertOk();
        $this->assertSame('partially_refunded', $g['order']->fresh()->status);
        $this->assertSame('partially_refunded', $g['payment']->fresh()->status->value);
        $this->assertSame(2000.0, (float) $g['payment']->fresh()->refunded_amount);
        $this->assertSame('valid', $g['ticket']->fresh()->status); // partial: ticket stays

        // Exact redelivery: dedupe on event type + refund id.
        $this->postJson('/api/webhooks/payment-provider', $payload, ['verif-hash' => 'valid'])->assertOk();
        $this->assertSame(2000.0, (float) $g['payment']->fresh()->refunded_amount);
    }

    public function test_refund_event_missing_amount_fails_closed_not_full_refund(): void
    {
        Queue::fake();
        $g = $this->graph();
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->once()->andReturn(true);
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'refund.processed',
            'data' => [
                'id' => 901, 'transaction_reference' => $g['order']->payment_intent_id,
                'status' => 'processed', // amount absent
            ],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('completed', $g['order']->fresh()->status);
        $this->assertSame('success', $g['payment']->fresh()->status->value);
        $this->assertSame('valid', $g['ticket']->fresh()->status);
    }

    public function test_refund_pending_then_processed_and_refund_failed_reverts(): void
    {
        Queue::fake();
        $g = $this->graph();
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->times(4)->andReturn(true);
        $this->app->instance(PaystackService::class, $paystack);
        $ref = $g['order']->payment_intent_id;

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'refund.pending',
            'data' => ['id' => 902, 'transaction_reference' => $ref, 'amount' => 500000, 'status' => 'pending'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();
        $this->assertSame('refund_pending', $g['payment']->fresh()->status->value);
        $this->assertSame('completed', $g['order']->fresh()->status);
        $this->assertSame('valid', $g['ticket']->fresh()->status);

        // Same refund id, different event type: must still apply.
        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'refund.processed',
            'data' => ['id' => 902, 'transaction_reference' => $ref, 'amount' => 500000, 'status' => 'processed'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();
        $this->assertSame('refunded', $g['order']->fresh()->status);
        $this->assertSame('void', $g['ticket']->fresh()->status);

        // Separate order: pending -> failed reverts to success.
        $g2 = $this->graph();
        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'refund.pending',
            'data' => ['id' => 903, 'transaction_reference' => $g2['order']->payment_intent_id, 'amount' => 500000, 'status' => 'pending'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();
        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'refund.failed',
            'data' => ['id' => 903, 'transaction_reference' => $g2['order']->payment_intent_id, 'amount' => 500000, 'status' => 'failed'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();
        $this->assertSame('success', $g2['payment']->fresh()->status->value);
        $this->assertSame('valid', $g2['ticket']->fresh()->status);
    }

    public function test_dispute_resolve_declined_does_not_void_accepted_does(): void
    {
        Queue::fake();
        $g = $this->graph();
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->twice()->andReturn(true);
        $this->app->instance(PaystackService::class, $paystack);
        $dispute = fn (array $graph, int $id, string $resolution) => [
            'event' => 'charge.dispute.resolve',
            'data' => [
                'id' => $id, 'refund_amount' => 500000, 'status' => 'resolved',
                'resolution' => $resolution,
                'transaction' => ['id' => 123456, 'reference' => $graph['order']->payment_intent_id, 'amount' => 500000],
            ],
        ];

        $this->postJson('/api/webhooks/payment-provider', $dispute($g, 904, 'declined'), ['x-paystack-signature' => 'valid'])->assertOk();
        $this->assertSame('completed', $g['order']->fresh()->status);
        $this->assertSame('valid', $g['ticket']->fresh()->status);

        $g2 = $this->graph();
        $this->postJson('/api/webhooks/payment-provider', $dispute($g2, 906, 'merchant-accepted'), ['x-paystack-signature' => 'valid'])->assertOk();
        $this->assertSame('chargeback', $g2['order']->fresh()->status);
        $this->assertSame('void', $g2['ticket']->fresh()->status);
    }

    public function test_webhook_job_refund_event_never_heals_as_success(): void
    {
        $g = $this->graph();
        $g['ticket']->delete(); // completed without tickets: heal bait
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyTransaction')->never();
        $this->app->instance(PaystackService::class, $paystack);

        (new ProcessPaystackWebhookJob([
            'event' => 'refund.processed',
            'data' => [
                'id' => 905, 'transaction_reference' => $g['order']->payment_intent_id,
                'amount' => 500000, 'status' => 'processed',
            ],
        ]))->handle($paystack);

        $this->assertSame('refunded', $g['order']->fresh()->status);
        $this->assertSame(0, Ticket::where('order_id', $g['order']->id)->count());
    }

    public function test_gateway_response_redactor_and_scrub_command(): void
    {
        $payload = ['data' => [
            'authorization' => ['authorization_code' => 'AUTH_secret', 'last4' => '4242', 'reusable' => true],
            'authorization_url' => 'https://checkout.paystack.com/abc',
            'card' => ['token' => 'flw_tok_secret', 'last_4digits' => '1881'],
            'amount' => 500000,
        ]];
        $redacted = GatewayResponseRedactor::redact($payload);
        $this->assertSame('[redacted]', $redacted['data']['authorization']['authorization_code']);
        $this->assertSame('[redacted]', $redacted['data']['card']['token']);
        $this->assertSame('4242', $redacted['data']['authorization']['last4']);
        $this->assertSame('https://checkout.paystack.com/abc', $redacted['data']['authorization_url']);

        // Legacy plaintext row (written via query builder, bypassing
        // the model mutator), then scrub dry-run + real.
        $g = $this->graph();
        DB::table('payments')->where('id', $g['payment']->id)
            ->update(['gateway_response' => json_encode($payload)]);

        Artisan::call('payments:scrub-gateway-response', ['--dry-run' => true]);
        $this->assertStringContainsString('AUTH_secret',
            (string) DB::table('payments')->where('id', $g['payment']->id)->value('gateway_response'));

        Artisan::call('payments:scrub-gateway-response');
        $stored = (string) DB::table('payments')->where('id', $g['payment']->id)->value('gateway_response');
        $this->assertStringNotContainsString('AUTH_secret', $stored);
        $this->assertStringNotContainsString('flw_tok_secret', $stored);
        $this->assertStringContainsString('authorization_url', $stored);

        // Model mutator: even a direct Eloquent write is redacted.
        $g['payment']->update(['gateway_response' => $payload]);
        $this->assertSame('[redacted]',
            $g['payment']->fresh()->gateway_response['data']['card']['token']);
    }

    public function test_webhook_success_stores_redacted_gateway_response(): void
    {
        Queue::fake();
        $g = $this->graph('paystack', ['status' => 'pending'], ['status' => 'pending']);
        $g['ticket']->delete();
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->once()->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->once()->andReturn([
            'status' => 'success', 'id' => 123456,
            'reference' => $g['order']->payment_intent_id,
            'amount' => 500000, 'currency' => 'NGN',
            'authorization' => ['authorization_code' => 'AUTH_live_secret', 'last4' => '4242'],
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['id' => 123456, 'reference' => $g['order']->payment_intent_id],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $stored = (string) DB::table('payments')->where('id', $g['payment']->id)->value('gateway_response');
        $this->assertStringNotContainsString('AUTH_live_secret', $stored);
        $this->assertSame('completed', $g['order']->fresh()->status);
    }

    private function checkoutGraph(string $currency = 'NGN'): array
    {
        $user = User::factory()->create(['emailVerified' => true]);
        $organizer = User::factory()->create();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->organizer()->create(['displayName' => $organizer->name])->id,
            'status' => 'published', 'currency' => $currency,
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published', 'price' => 5000,
            'quantity' => 100, 'sold_count' => 0, 'currency' => $currency,
        ]);

        return compact('user', 'event', 'tier');
    }

    public function test_idempotency_payload_mismatch_409_and_terminal_supersede(): void
    {
        Http::fake(['api.paystack.co/*' => Http::response([
            'status' => true, 'message' => 'ok',
            'data' => ['authorization_url' => 'https://checkout.paystack.com/x', 'reference' => 'r'],
        ])]);
        ['user' => $user, 'event' => $event, 'tier' => $tier] = $this->checkoutGraph();
        Sanctum::actingAs($user);
        $payload = [
            'event_id' => $event->id, 'gateway' => 'paystack',
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
            'idempotency_key' => 'key-retry-1',
        ];

        $first = $this->postJson('/api/checkout/create-payment-intent', $payload)->assertOk();
        $firstOrderId = $first->json('order_id');

        // Equivalent replay: same order, no second gateway init.
        $this->postJson('/api/checkout/create-payment-intent', $payload)
            ->assertOk()->assertJsonPath('order_id', $firstOrderId);
        Http::assertSentCount(1);

        // Different payload under the same key: 409, never a silent
        // replay of a different purchase.
        $this->postJson('/api/checkout/create-payment-intent', array_merge($payload, [
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 2]],
        ]))->assertStatus(409);

        // Declined/failed attempt: equivalent retry supersedes it
        // with a fresh order under the same key.
        Order::whereKey($firstOrderId)->update(['status' => 'failed']);
        Payment::where('order_id', $firstOrderId)->update(['status' => 'failed']);
        $retry = $this->postJson('/api/checkout/create-payment-intent', $payload)->assertOk();
        $this->assertNotSame($firstOrderId, $retry->json('order_id'));
        $this->assertSame('pending', Order::find($retry->json('order_id'))->status);
        Http::assertSentCount(2);
    }

    public function test_non_ngn_currency_passed_to_both_gateway_inits(): void
    {
        config(['payment.currency' => 'USD']);
        Http::fake([
            'api.paystack.co/*' => Http::response([
                'status' => true, 'data' => ['authorization_url' => 'https://x', 'reference' => 'r'],
            ]),
            'api.flutterwave.com/*' => Http::response([
                'status' => 'success', 'data' => ['link' => 'https://x'],
            ]),
        ]);
        ['user' => $user, 'event' => $event, 'tier' => $tier] = $this->checkoutGraph('USD');
        Sanctum::actingAs($user);

        foreach (['paystack', 'flutterwave'] as $gateway) {
            $this->postJson('/api/checkout/create-payment-intent', [
                'event_id' => $event->id, 'gateway' => $gateway,
                'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
                'idempotency_key' => 'key-usd-' . $gateway,
            ])->assertOk()->assertJsonPath('currency', 'USD');
        }

        Http::assertSent(fn ($r) => str_contains($r->url(), 'paystack') && $r['currency'] === 'USD');
        Http::assertSent(fn ($r) => str_contains($r->url(), 'flutterwave') && $r['currency'] === 'USD');
    }

    public function test_saved_charge_top_level_error_is_failed_and_missing_amount_fails_closed(): void
    {
        $user = User::factory()->create();
        $method = PaymentMethod::factory()->for($user)->create();
        $service = app(SavedPaymentMethodChargeService::class);

        // Paystack status:false (invalid authorization): failed, not pending.
        Http::fake(['api.paystack.co/*' => Http::sequence()
            ->push(['status' => false, 'message' => 'Invalid authorization code'], 400)
            ->push([
                'status' => true, 'message' => 'ok',
                'data' => ['id' => 1, 'status' => 'success', 'reference' => 'ref_no_amount'],
            ]),
        ]);
        $declined = $service->charge($user, $method, 500000, 'NGN', 'ref_top_false');
        $this->assertSame('failed', $declined['status']);
        $this->assertSame('failed', $declined['payment']->fresh()->status->value);

        // Claimed success missing amount/currency: fail closed, pending.
        $method2 = PaymentMethod::factory()->for($user)->create();
        $unproven = $service->charge($user, $method2, 500000, 'NGN', 'ref_no_amount');
        $this->assertSame('pending', $unproven['status']);
        $this->assertSame('pending', $unproven['payment']->fresh()->status->value);
    }

    public function test_saved_charge_refund_pending_guards_submit_and_reconcile(): void
    {
        $g = $this->graph('paystack', ['status' => 'pending'], ['status' => 'refund_pending']);
        $g['ticket']->delete();
        $method = PaymentMethod::factory()->for($g['user'])->create();
        $g['payment']->update(['payment_method_id' => $method->id, 'action_type' => 'pending']);

        Http::fake();
        $result = app(SavedPaymentMethodChargeService::class)
            ->submitAction($g['user'], $g['payment']->fresh(), 'pending');
        $this->assertSame('pending', $result['status']);
        Http::assertNothingSent();

        // Reconciliation: gateway says success, refund in flight =>
        // no fulfilment, no tickets.
        Http::fake(['api.paystack.co/transaction/verify/*' => Http::response([
            'status' => true, 'message' => 'ok',
            'data' => [
                'id' => 123456, 'status' => 'success',
                'reference' => $g['order']->payment_intent_id,
                'amount' => 500000, 'currency' => 'NGN',
            ],
        ])]);
        Artisan::call('payments:reconcile');
        $this->assertSame('pending', $g['order']->fresh()->status);
        $this->assertSame('refund_pending', $g['payment']->fresh()->status->value);
        $this->assertSame(0, Ticket::where('order_id', $g['order']->id)->count());
    }

    public function test_saved_charge_late_inventory_exhausted_auto_refunds(): void
    {
        $g = $this->graph('paystack', ['status' => 'expired'], ['status' => 'pending']);
        $g['ticket']->delete();
        $g['tier']->update(['quantity' => 1, 'sold_count' => 1]); // sold out
        $g['order']->items()->update(['inventory_reserved' => false]);
        $method = PaymentMethod::factory()->for($g['user'])->create();

        Http::fake([
            'api.paystack.co/transaction/charge_authorization' => fn ($r) => Http::response([
                'status' => true, 'message' => 'ok',
                'data' => [
                    'id' => 123456, 'status' => 'success', 'reference' => $r['reference'],
                    'amount' => $r['amount'], 'currency' => $r['currency'],
                ],
            ]),
            'api.paystack.co/refund' => Http::response([
                'status' => true, 'message' => 'Refund has been queued',
                'data' => ['id' => 606, 'amount' => 500000, 'status' => 'pending'],
            ]),
        ]);

        $result = app(SavedPaymentMethodChargeService::class)->charge(
            $g['user'], $method, 500000, 'NGN',
            'ref_late_saved_charge', $g['order']
        );

        $this->assertStringContainsString('refund', strtolower((string) $result['message']));
        $this->assertSame('refunded', $g['order']->fresh()->status);
        $payment = Payment::where('order_id', $g['order']->id)
            ->where('payment_method_id', $method->id)->first();
        $this->assertSame('refunded', $payment->status->value);
        $this->assertSame(0, Ticket::where('order_id', $g['order']->id)->count());
        Http::assertSent(fn ($r) => str_contains($r->url(), '/refund'));
    }

    public function test_reconcile_refunds_old_flutterwave_payment_verify_by_id(): void
    {
        $g = $this->graph('flutterwave');
        // Paid 30 days ago: outside the old 12h/24h created_at window.
        DB::table('payments')->where('id', $g['payment']->id)->update([
            'created_at' => now()->subDays(30), 'updated_at' => now()->subDays(30),
        ]);
        DB::table('orders')->where('id', $g['order']->id)->update([
            'created_at' => now()->subDays(30), 'updated_at' => now()->subDays(30),
        ]);

        Http::fake(['api.flutterwave.com/v3/transactions/123456/verify' => Http::response([
            'status' => 'success', 'message' => 'ok',
            'data' => [
                'id' => 123456, 'tx_ref' => $g['order']->payment_intent_id,
                'status' => 'successful', 'amount' => 5000, 'currency' => 'NGN',
                'amount_refunded' => 5000,
                'card' => ['token' => 'flw_tok_secret'],
            ],
        ])]);

        Artisan::call('refunds:reconcile');

        $this->assertSame('refunded', $g['order']->fresh()->status);
        $this->assertSame('refunded', $g['payment']->fresh()->status->value);
        $this->assertSame('void', $g['ticket']->fresh()->status);
        $stored = (string) DB::table('payments')->where('id', $g['payment']->id)->value('gateway_response');
        $this->assertStringNotContainsString('flw_tok_secret', $stored);
    }
}

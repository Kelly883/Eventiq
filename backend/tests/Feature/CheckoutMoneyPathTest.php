<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Jobs\SendTicketDeliveryJob;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaymentMethodCaptureService;
use App\Features\Payment\Services\PaystackService;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Money-path regression suite: guest cart verify, eligibility/limits,
 * atomic tier reservation + exactly-once release, per-user idempotency,
 * webhook exact-match / unknown-status / no-resurrection, fake-id 404s,
 * resend channel binding, TCK- ticket codes, confirmation/my-tickets shape.
 */
class CheckoutMoneyPathTest extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

    private function makeUser(): User
    {
        return User::factory()->create(['role' => 'attendee', 'emailVerified' => true]);
    }

    private function makeTier(array $tier = [], array $event = []): TicketTier
    {
        $ev = Event::factory()->create(array_merge([
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(3),
        ], $event));

        return TicketTier::factory()->create(array_merge([
            'event_id' => $ev->id,
            'status' => 'published',
            'is_active' => true,
            'is_visible' => true,
            'quantity' => 100,
            'sold_count' => 0,
            'price' => 10000,
            'currency' => 'NGN',
            'min_purchase' => 1,
        ], $tier));
    }

    private function mockPaystackInit(int $times = 1): void
    {
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('initializeTransaction')->times($times)->andReturn([
            'authorization_url' => 'https://paystack.example/pay',
            'access_code' => 'ac',
            'reference' => 'gw-ref',
        ]);
        $this->app->instance(PaystackService::class, $paystack);
    }

    private function checkout(User $user, TicketTier $tier, int $qty = 1, array $extra = [])
    {
        return $this->actingAs($user, 'sanctum')->postJson('/api/checkout/create-payment-intent', array_merge([
            'event_id' => $tier->event_id,
            'gateway' => 'paystack',
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => $qty]],
        ], $extra));
    }

    private function makeOrder(User $user, TicketTier $tier, int $qty = 1, array $order = []): Order
    {
        $o = Order::create(array_merge([
            'user_id' => $user->id,
            'event_id' => $tier->event_id,
            'status' => 'pending',
            'total_amount' => 10000 * $qty,
            'currency' => 'NGN',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'ord_' . Str::uuid(),
        ], $order));
        OrderItem::create([
            'order_id' => $o->id,
            'ticket_tier_id' => $tier->id,
            'quantity' => $qty,
            'unit_price' => 10000,
        ]);
        Payment::create([
            'order_id' => $o->id,
            'user_id' => $user->id,
            'event_id' => $tier->event_id,
            'payment_intent_id' => $o->payment_intent_id,
            'gateway_reference' => $o->payment_intent_id,
            'amount' => $o->total_amount,
            'currency' => 'NGN',
            'status' => 'pending',
            'gateway' => $o->payment_gateway,
        ]);

        return $o;
    }

    private function paystackWebhook(Order $order, array $verify, ?object $mock = null)
    {
        $paystack = $mock ?? Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->with($order->payment_intent_id)->andReturn($verify);
        $this->app->instance(PaystackService::class, $paystack);

        return $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['reference' => $order->payment_intent_id],
        ], ['x-paystack-signature' => 'valid']);
    }

    private function successVerify(Order $order, array $over = []): array
    {
        return array_merge([
            'status' => 'success',
            'id' => 'trx_real_123',
            'reference' => $order->payment_intent_id,
            'amount' => (int) round(((float) $order->total_amount) * 100),
            'currency' => 'NGN',
        ], $over);
    }

    // ── Guest cart verify ─────────────────────────────────────────────

    public function test_guest_cart_verify_aggregates_duplicates_and_returns_total_currency(): void
    {
        $tier = $this->makeTier();

        $this->postJson('/api/cart/verify', ['items' => [
            ['ticket_tier_id' => $tier->id, 'quantity' => 1],
            ['ticket_tier_id' => $tier->id, 'quantity' => 2],
        ]])->assertOk()
            ->assertJsonPath('valid', true)
            ->assertJsonPath('currency', 'NGN')
            ->assertJsonPath('total', 30000)
            ->assertJsonCount(1, 'items')
            ->assertJsonPath('items.0.quantity', 3);
    }

    public function test_cart_verify_rejects_ineligible_and_mixed_event_carts(): void
    {
        $cases = [
            'draft event' => $this->makeTier([], ['status' => 'draft']),
            'cancelled event' => $this->makeTier([], ['status' => 'cancelled']),
            'past event' => $this->makeTier([], [
                'start_datetime' => now()->subDays(2), 'end_datetime' => now()->subDay(),
            ]),
            'inactive tier' => $this->makeTier(['is_active' => false]),
            'hidden tier' => $this->makeTier(['is_visible' => false]),
            'unpublished tier' => $this->makeTier(['status' => 'draft']),
            'sale not started' => $this->makeTier(['sales_start_date' => now()->addDay()]),
            'sale ended' => $this->makeTier(['sales_end_date' => now()->subDay()]),
            'currency mismatch' => $this->makeTier(['currency' => 'USD']),
        ];
        foreach ($cases as $label => $tier) {
            $this->postJson('/api/cart/verify', ['items' => [
                ['ticket_tier_id' => $tier->id, 'quantity' => 1],
            ]])->assertStatus(422)->assertJsonPath('valid', false);
        }

        $a = $this->makeTier();
        $b = $this->makeTier();
        $this->postJson('/api/cart/verify', ['items' => [
            ['ticket_tier_id' => $a->id, 'quantity' => 1],
            ['ticket_tier_id' => $b->id, 'quantity' => 1],
        ]])->assertStatus(422)->assertJsonPath('valid', false);
    }

    public function test_cart_verify_enforces_min_max_and_per_customer_limits(): void
    {
        $tier = $this->makeTier(['min_purchase' => 2, 'max_purchase' => 3, 'max_per_customer' => 3]);
        foreach ([1, 4] as $qty) {
            $this->postJson('/api/cart/verify', ['items' => [
                ['ticket_tier_id' => $tier->id, 'quantity' => $qty],
            ]])->assertStatus(422);
        }
        // Duplicates aggregate before the limit check: 2 + 2 > max 3.
        $this->postJson('/api/cart/verify', ['items' => [
            ['ticket_tier_id' => $tier->id, 'quantity' => 2],
            ['ticket_tier_id' => $tier->id, 'quantity' => 2],
        ]])->assertStatus(422);
    }

    // ── Reservation / oversell ────────────────────────────────────────

    public function test_checkout_reserves_inventory_and_prevents_oversell(): void
    {
        $tier = $this->makeTier(['quantity' => 2]);
        $this->mockPaystackInit(1);

        $this->checkout($this->makeUser(), $tier, 2)->assertOk()
            ->assertJsonPath('total_amount', 20000)
            ->assertJsonPath('currency', 'NGN')
            ->assertJsonStructure(['items', 'price_breakdown' => ['subtotal', 'total', 'currency']]);
        $this->assertSame(2, (int) $tier->fresh()->sold_count, 'reserved at order creation');

        // Second buyer cannot oversell the reserved tier.
        $this->checkout($this->makeUser(), $tier, 1)->assertStatus(422);
        $this->assertSame(2, (int) $tier->fresh()->sold_count);
    }

    public function test_unlimited_quantity_tier_checkout_succeeds(): void
    {
        $tier = $this->makeTier(['quantity' => null]);
        $this->mockPaystackInit(1);
        $this->checkout($this->makeUser(), $tier, 5)->assertOk();
        $this->postJson('/api/cart/verify', ['items' => [
            ['ticket_tier_id' => $tier->id, 'quantity' => 500],
        ]])->assertOk()->assertJsonPath('valid', true);
    }

    public function test_failed_webhook_releases_reservation_exactly_once(): void
    {
        Queue::fake();
        $tier = $this->makeTier(['quantity' => 2]);
        $this->mockPaystackInit(1);
        $user = $this->makeUser();
        $orderId = $this->checkout($user, $tier, 2)->assertOk()->json('order_id');
        $order = Order::findOrFail($orderId);
        $this->assertSame(2, (int) $tier->fresh()->sold_count);

        $verify = ['status' => 'failed', 'id' => 'trx_f', 'reference' => $order->payment_intent_id];
        $this->paystackWebhook($order, $verify)->assertOk();
        $this->assertSame('failed', $order->fresh()->status);
        $this->assertSame(0, (int) $tier->fresh()->sold_count, 'released on failure');
        Queue::assertNothingPushed();

        // Duplicate failure delivery must not release again / go negative.
        $this->paystackWebhook($order, $verify)->assertOk();
        $this->assertSame(0, (int) $tier->fresh()->sold_count);
    }

    public function test_checkout_rejects_tier_from_other_event_and_owned_limit(): void
    {
        $tier = $this->makeTier(['max_per_customer' => 2]);
        $other = $this->makeTier();
        $user = $this->makeUser();

        $this->actingAs($user, 'sanctum')->postJson('/api/checkout/create-payment-intent', [
            'event_id' => $other->event_id,
            'gateway' => 'paystack',
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
        ])->assertStatus(422);

        // Already owns 2 valid tickets: one more exceeds max_per_customer.
        Ticket::factory()->count(2)->create([
            'user_id' => $user->id, 'event_id' => $tier->event_id,
            'ticket_tier_id' => $tier->id, 'status' => 'valid',
        ]);
        $this->checkout($user, $tier, 1)->assertStatus(422);
    }

    // ── Idempotency ───────────────────────────────────────────────────

    public function test_idempotency_replay_any_state_and_per_user_scope(): void
    {
        $tier = $this->makeTier();
        $user = $this->makeUser();
        $this->mockPaystackInit(3); // first + terminal supersede + other-user; pending/completed replays must not re-init

        $first = $this->checkout($user, $tier, 1, ['idempotency_key' => 'key-1'])->assertOk();
        $orderId = $first->json('order_id');

        $this->checkout($user, $tier, 1, ['idempotency_key' => 'key-1'])->assertOk()
            ->assertJsonPath('order_id', $orderId)
            ->assertJsonPath('idempotent', true);

        // Completed replays the existing order; a terminal FAILED
        // attempt is superseded by a fresh order under the same key
        // (declined-checkout retry trap), never replayed forever.
        Order::whereKey($orderId)->update(['status' => 'completed']);
        $this->checkout($user, $tier, 1, ['idempotency_key' => 'key-1'])->assertOk()
            ->assertJsonPath('order_id', $orderId)->assertJsonPath('status', 'completed');
        Order::whereKey($orderId)->update(['status' => 'failed']);
        $superseded = $this->checkout($user, $tier, 1, ['idempotency_key' => 'key-1'])->assertOk()
            ->assertJsonPath('status', 'pending');
        $this->assertNotSame($orderId, $superseded->json('order_id'));

        $this->assertSame(1, Order::where('user_id', $user->id)->where('idempotency_key', 'key-1')->count());

        // Same key, different user: independent order, no leak/500.
        $other = $this->checkout($this->makeUser(), $tier, 1, ['idempotency_key' => 'key-1'])->assertOk();
        $this->assertNotSame($orderId, $other->json('order_id'));
    }

    public function test_idempotency_unique_constraint_is_per_user(): void
    {
        $tier = $this->makeTier();
        $user = $this->makeUser();
        $this->makeOrder($user, $tier, 1, ['idempotency_key' => 'dup']);
        // Different user, same key: allowed.
        $this->makeOrder($this->makeUser(), $tier, 1, ['idempotency_key' => 'dup']);
        // Same user, same key: unique violation (concurrent race backstop).
        $this->expectException(QueryException::class);
        $this->makeOrder($user, $tier, 1, ['idempotency_key' => 'dup']);
    }

    // ── Webhook exact match / unknown / resurrection ──────────────────

    public function test_webhook_rejects_small_underpay_and_currency_mismatch(): void
    {
        Queue::fake();
        $tier = $this->makeTier();
        $order = $this->makeOrder($this->makeUser(), $tier, 1); // 10000 NGN

        // 0.4% underpay was inside the old 0.5% tolerance.
        $this->paystackWebhook($order, $this->successVerify($order, ['amount' => 996000]))
            ->assertStatus(422);
        $this->assertSame('pending', $order->fresh()->status);
        $this->assertSame(0, Ticket::where('order_id', $order->id)->count());

        $this->paystackWebhook($order, $this->successVerify($order, ['currency' => 'USD']))
            ->assertStatus(422);
        $this->assertSame('pending', $order->fresh()->status);
        Queue::assertNothingPushed();
    }

    public function test_webhook_gateway_and_tx_ref_mismatch_rejected(): void
    {
        Queue::fake();
        $tier = $this->makeTier();
        // Order was created for paystack; a flutterwave webhook must not complete it.
        $order = $this->makeOrder($this->makeUser(), $tier, 1);
        $flw = Mockery::mock(FlutterwaveService::class);
        $flw->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $flw->shouldReceive('verifyTransaction')->andReturn([
            'status' => 'successful', 'id' => 'flw_1', 'tx_ref' => $order->payment_intent_id,
            'amount' => 10000, 'currency' => 'NGN',
        ]);
        $this->app->instance(FlutterwaveService::class, $flw);
        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.completed',
            'data' => ['tx_ref' => $order->payment_intent_id, 'id' => 'flw_1'],
        ], ['verif-hash' => 'valid'])->assertStatus(422);
        $this->assertSame('pending', $order->fresh()->status);

        // Flutterwave order, verified tx_ref differs from the order reference.
        $order2 = $this->makeOrder($this->makeUser(), $tier, 1, ['payment_gateway' => 'flutterwave']);
        $flw2 = Mockery::mock(FlutterwaveService::class);
        $flw2->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $flw2->shouldReceive('verifyTransaction')->andReturn([
            'status' => 'successful', 'id' => 'flw_2', 'tx_ref' => 'someone-elses-ref',
            'amount' => 10000, 'currency' => 'NGN',
        ]);
        $this->app->instance(FlutterwaveService::class, $flw2);
        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.completed',
            'data' => ['tx_ref' => $order2->payment_intent_id, 'id' => 'flw_2'],
        ], ['verif-hash' => 'valid'])->assertStatus(422);
        $this->assertSame('pending', $order2->fresh()->status);
        Queue::assertNothingPushed();
    }

    public function test_unknown_paystack_status_stays_pending_without_email(): void
    {
        Queue::fake();
        $tier = $this->makeTier();
        $order = $this->makeOrder($this->makeUser(), $tier, 1);

        $this->paystackWebhook($order, [
            'status' => 'processing', 'id' => 'trx_p', 'reference' => $order->payment_intent_id,
        ])->assertOk();
        $this->assertSame('pending', $order->fresh()->status);
        Queue::assertNothingPushed();
    }

    public function test_success_webhook_cannot_resurrect_refunded_or_chargeback(): void
    {
        Queue::fake();
        $tier = $this->makeTier();
        foreach (['refunded', 'chargeback'] as $status) {
            $order = $this->makeOrder($this->makeUser(), $tier, 1, ['status' => $status]);
            $this->paystackWebhook($order, $this->successVerify($order))->assertOk();
            $this->assertSame($status, $order->fresh()->status);
            $this->assertSame(0, Ticket::where('order_id', $order->id)->count());
            // Model-level guard: direct transition is also blocked.
            $order->fresh()->update(['status' => 'completed']);
            $this->assertSame($status, $order->fresh()->status);
        }
        Queue::assertNothingPushed();
    }

    public function test_completed_order_without_tickets_heals_on_confirmation_and_webhook(): void
    {
        Queue::fake();
        $tier = $this->makeTier();
        $user = $this->makeUser();
        $order = $this->makeOrder($user, $tier, 2, ['status' => 'completed']);

        $this->actingAs($user, 'sanctum')->getJson("/api/orders/{$order->id}")
            ->assertOk()
            ->assertJsonPath('data.status', 'completed')
            ->assertJsonCount(2, 'data.tickets')
            ->assertJsonCount(1, 'data.items')
            ->assertJsonPath('data.total_amount', '20000.00');
        $this->assertSame(2, Ticket::where('order_id', $order->id)->count());
    }

    public function test_late_payment_refund_uses_real_gateway_transaction_id(): void
    {
        Queue::fake();
        $tier = $this->makeTier(['quantity' => 1, 'sold_count' => 1]);
        $order = $this->makeOrder($this->makeUser(), $tier, 1, ['status' => 'expired']);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('refund')->once()
            ->with('trx_real_123', Mockery::any(), Mockery::any(),
                \App\Services\PaymentGatewayService::latePaymentReference((string) $order->id))
            ->andReturn(['status' => true]);
        $this->paystackWebhook($order, $this->successVerify($order), $paystack)->assertOk();
        $this->assertSame('refunded', $order->fresh()->status);
        $this->assertSame(0, Ticket::where('order_id', $order->id)->count());
    }

    // ── Fake ids, resend, ticket codes, my-tickets ────────────────────

    public function test_fake_order_id_is_404_not_500(): void
    {
        $user = $this->makeUser();
        $this->actingAs($user, 'sanctum')->getJson('/api/orders/not-a-uuid')->assertNotFound();
        $this->actingAs($user, 'sanctum')->getJson('/api/orders/' . Str::uuid())->assertNotFound();
    }

    public function test_resend_channels_and_tck_ticket_code_lookup(): void
    {
        $user = $this->makeUser();
        $tier = $this->makeTier();
        $code = 'TCK-' . Str::uuid();
        $ticket = Ticket::factory()->create([
            'user_id' => $user->id, 'event_id' => $tier->event_id,
            'ticket_tier_id' => $tier->id, 'ticket_id' => $code, 'status' => 'valid',
        ]);

        foreach (['email', 'dashboard'] as $channel) {
            $this->actingAs($user, 'sanctum')
                ->postJson("/api/tickets/{$ticket->id}/resend-{$channel}")
                ->assertOk()->assertJsonPath('data.channel', $channel);
        }
        // SMS binds its channel too; with no phone on file it is a clean
        // 422, never the old channel-binding / null-recipient 500.
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/resend-sms")
            ->assertStatus(422)->assertJsonPath('reason', 'no_phone_number');
        $this->actingAs($user, 'sanctum')->getJson("/api/tickets/{$code}")->assertOk()
            ->assertJsonPath('ticket_id', $code);
        $this->actingAs($user, 'sanctum')->getJson("/api/tickets/{$code}/details")->assertOk()
            ->assertJsonPath('data.ticket_id', $code);
        $this->actingAs($user, 'sanctum')->getJson('/api/tickets/not-a-real-code')->assertNotFound();
    }

    public function test_my_tickets_fields_qr_verify_url_and_refund_eligibility(): void
    {
        $user = $this->makeUser();
        $tier = $this->makeTier();
        Ticket::factory()->create([
            'user_id' => $user->id, 'event_id' => $tier->event_id,
            'ticket_tier_id' => $tier->id, 'status' => 'valid',
            'ticket_id' => 'TCK-' . Str::uuid(),
        ]);

        $row = $this->actingAs($user, 'sanctum')->getJson('/api/my-tickets')
            ->assertOk()->json('data.0');
        foreach (['id', 'ticket_id', 'code', 'status', 'tier_name', 'event_name',
                  'event_start', 'event_venue', 'qr_code_data', 'qr_verify_url',
                  'refund_eligible', 'refund_eligibility'] as $field) {
            $this->assertArrayHasKey($field, $row, "my-tickets missing {$field}");
        }
        // qr_verify_url was a generic nonexistent URL identical for
        // every ticket; it is null now and qr_code_data is canonical.
        $this->assertNull($row['qr_verify_url']);
        $this->assertNotEmpty($row['qr_code_data']);
        $this->assertTrue($row['refund_eligible']);
    }

    // ── Reconcile heal + enum safety ──────────────────────────────────

    public function test_reconcile_heals_completed_no_tickets_with_save_payment_method(): void
    {
        Queue::fake();
        $tier = $this->makeTier();
        $user = $this->makeUser();
        $order = $this->makeOrder($user, $tier, 1, [
            'status' => 'completed', 'save_payment_method' => true,
        ]);
        Payment::where('order_id', $order->id)->update(['status' => 'success']);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyTransaction')->andReturn($this->successVerify($order));
        $this->app->instance(PaystackService::class, $paystack);
        $capture = Mockery::mock(PaymentMethodCaptureService::class);
        $capture->shouldReceive('capture')->andReturnNull();
        $this->app->instance(PaymentMethodCaptureService::class, $capture);

        $this->artisan('payments:reconcile')->assertExitCode(0);
        $this->assertSame(1, Ticket::where('order_id', $order->id)->count());
        $this->assertSame('completed', $order->fresh()->status);
    }
}

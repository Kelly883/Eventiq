<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Prod 2026-12-28: checkout returned 200 (ord_f91b96b3…) but the order
 * stayed pending through auto-polling AND the manual status check.
 * Every fulfilment path was dead in the deployed topology:
 *  - gateway callback_url points at the FRONTEND /checkout/callback,
 *    which only polls GET /orders/{id};
 *  - GET /orders/{id} never verified with the gateway;
 *  - dashboard webhooks (/payments/{gateway}/webhook) only queued a
 *    job, and prod has no queue worker (frontend+backend only).
 * These tests pin: poll/manual check verifies + fulfils, dashboard
 * webhook processes synchronously, exact-money rules still apply.
 */
class PaymentPendingFulfilmentTest extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

    private function makeOrder(string $gateway = 'paystack', int $qty = 2): array
    {
        $user = User::factory()->create(['role' => 'attendee', 'emailVerified' => true]);
        $event = Event::factory()->create([
            'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(3),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'is_active' => true, 'is_visible' => true,
            'quantity' => 100, 'sold_count' => $qty,
            'price' => 10000, 'currency' => 'NGN', 'min_purchase' => 1,
        ]);
        $order = Order::create([
            'user_id' => $user->id, 'event_id' => $event->id,
            'status' => 'pending', 'total_amount' => 10000 * $qty,
            'currency' => 'NGN', 'payment_gateway' => $gateway,
            'payment_intent_id' => 'ord_' . Str::uuid(),
        ]);
        OrderItem::create([
            'order_id' => $order->id, 'ticket_tier_id' => $tier->id,
            'quantity' => $qty, 'unit_price' => 10000,
            'inventory_reserved' => true,
        ]);
        Payment::create([
            'order_id' => $order->id, 'user_id' => $user->id,
            'event_id' => $event->id,
            'payment_intent_id' => $order->payment_intent_id,
            'gateway_reference' => $order->payment_intent_id,
            'amount' => $order->total_amount, 'currency' => 'NGN',
            'status' => 'pending', 'gateway' => $gateway,
        ]);

        return [$user, $order];
    }

    public function test_order_poll_verifies_paystack_and_fulfils_pending_order(): void
    {
        [$user, $order] = $this->makeOrder('paystack', 2);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyTransaction')
            ->with($order->payment_intent_id)
            ->andReturn([
                'status' => 'success', 'id' => 'trx_poll_1',
                'reference' => $order->payment_intent_id,
                'amount' => 2000000, 'currency' => 'NGN',
            ]);
        $this->app->instance(PaystackService::class, $paystack);

        $this->actingAs($user, 'sanctum')->getJson("/api/orders/{$order->id}")
            ->assertOk()
            ->assertJsonPath('data.status', 'completed')
            ->assertJsonCount(2, 'data.tickets');

        $this->assertSame('completed', $order->fresh()->status);
        $this->assertSame('success', Payment::where('order_id', $order->id)->value('status')?->value
            ?? (string) Payment::where('order_id', $order->id)->value('status'));
        $this->assertSame(2, Ticket::where('order_id', $order->id)->count());

        // Second poll is idempotent: no duplicate tickets.
        $this->actingAs($user, 'sanctum')->getJson("/api/orders/{$order->id}")->assertOk();
        $this->assertSame(2, Ticket::where('order_id', $order->id)->count());
    }

    public function test_order_poll_verifies_flutterwave_by_reference_and_fulfils(): void
    {
        [$user, $order] = $this->makeOrder('flutterwave', 1);

        $flutterwave = Mockery::mock(FlutterwaveService::class);
        $flutterwave->shouldReceive('verifyByReference')
            ->with($order->payment_intent_id)
            ->andReturn([
                'status' => 'successful', 'id' => 987654,
                'tx_ref' => $order->payment_intent_id,
                'amount' => 10000, 'currency' => 'NGN',
            ]);
        $this->app->instance(FlutterwaveService::class, $flutterwave);

        $this->actingAs($user, 'sanctum')->getJson("/api/orders/{$order->id}")
            ->assertOk()
            ->assertJsonPath('data.status', 'completed')
            ->assertJsonCount(1, 'data.tickets');
        $this->assertSame(1, Ticket::where('order_id', $order->id)->count());
    }

    public function test_order_poll_keeps_pending_when_gateway_still_pending_or_amount_mismatches(): void
    {
        [$user, $order] = $this->makeOrder('paystack', 1);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyTransaction')
            ->andReturn(
                ['status' => 'pending', 'reference' => $order->payment_intent_id,
                    'amount' => 1000000, 'currency' => 'NGN'],
                // Success but underpaid: exact-money rule, stay pending.
                ['status' => 'success', 'id' => 'trx_short',
                    'reference' => $order->payment_intent_id,
                    'amount' => 500000, 'currency' => 'NGN'],
            );
        $this->app->instance(PaystackService::class, $paystack);

        $this->actingAs($user, 'sanctum')->getJson("/api/orders/{$order->id}")
            ->assertOk()->assertJsonPath('data.status', 'pending');

        // Bypass the per-order verify throttle for the second check.
        \Illuminate\Support\Facades\Cache::flush();
        $this->actingAs($user, 'sanctum')->getJson("/api/orders/{$order->id}")
            ->assertOk()->assertJsonPath('data.status', 'pending');

        $this->assertSame('pending', $order->fresh()->status);
        $this->assertSame(0, Ticket::where('order_id', $order->id)->count());
    }

    public function test_dashboard_webhook_processes_synchronously_without_a_worker(): void
    {
        [, $order] = $this->makeOrder('paystack', 1);
        // Database queue with no worker: a merely-queued job would
        // strand the order pending forever (the prod defect).
        config(['queue.default' => 'database']);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')
            ->with($order->payment_intent_id)
            ->andReturn([
                'status' => 'success', 'id' => 'trx_hook_1',
                'reference' => $order->payment_intent_id,
                'amount' => 1000000, 'currency' => 'NGN',
            ]);
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/payments/paystack/webhook', [
            'event' => 'charge.success',
            'data' => ['id' => 'trx_hook_1', 'reference' => $order->payment_intent_id],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('completed', $order->fresh()->status);
        $this->assertSame(1, Ticket::where('order_id', $order->id)->count());
    }

    public function test_completion_path_has_no_explicit_transaction_or_row_locks(): void
    {
        // Neon pooler (PgBouncer transaction mode) aborts explicit
        // multi-statement transactions server-side (25P02) — the same
        // poison checkout/publish removed. Completion + fulfilment
        // must stay autocommit with conditional transitions.
        foreach ([
            app_path('Features/Payment/Concerns/CompletesVerifiedPayment.php'),
            app_path('Features/Checkout/Services/OrderFulfilmentService.php'),
        ] as $path) {
            $source = file_get_contents($path);
            $this->assertStringNotContainsString('DB::transaction(', $source, $path);
            $this->assertStringNotContainsString('->lockForUpdate()', $source, $path);
        }
    }
}

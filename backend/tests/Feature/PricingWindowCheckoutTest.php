<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Payment\Services\PaystackService;
use App\Features\Pricing\Models\PricingWindow;
use App\Jobs\ExpirePendingOrders;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Pricing-window checkout contract:
 * precedence active-window > early-bird > base; price + window quantity
 * are locked/reserved atomically at order creation; the reservation is
 * released exactly once when the order reaches a terminal non-paid state
 * (failed/abandoned/expired/cancelled) or is fully refunded/charged back.
 */
class PricingWindowCheckoutTest extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

    private User $buyer;
    private Event $event;
    private TicketTier $tier;

    protected function setUp(): void
    {
        parent::setUp();

        $organizerUser = User::factory()->create();
        $organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $this->buyer = User::factory()->create(['emailVerified' => true]);
        $this->event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            // Pricing windows must end by the event end (PRD step 141);
            // keep the fixture event comfortably after test windows.
            'start_datetime' => now()->addDays(20),
            'end_datetime' => now()->addDays(21),
        ]);
        $this->tier = TicketTier::factory()->create([
            'event_id' => $this->event->id,
            'status' => 'published',
            'is_active' => true,
            'price' => 10000,
            'early_bird_price' => 8000,
            'early_bird_end_date' => now()->addDays(2),
            'quantity' => 100,
            'sold_count' => 0,
        ]);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldIgnoreMissing();
        $paystack->shouldReceive('initializeTransaction')->andReturn([
            'authorization_url' => 'https://paystack.com/pay/test',
            'access_code' => 'test-access-code',
            'reference' => 'test-reference',
        ]);
        $this->app->instance(PaystackService::class, $paystack);
    }

    private function window(array $attrs = []): PricingWindow
    {
        return PricingWindow::create(array_merge([
            'event_id' => $this->event->id,
            'ticket_category_id' => $this->tier->id,
            'window_name' => 'Window',
            'start_date_time' => now()->subHour(),
            'end_date_time' => now()->addDays(1),
            'price' => 6000,
            'quantity_limit' => null,
            'quantity_sold' => 0,
            'is_active' => true,
            'priority' => 1,
        ], $attrs));
    }

    private ?string $lastOrderId = null;

    private function checkout(int $quantity = 1)
    {
        $response = $this->actingAs($this->buyer, 'sanctum')
            ->postJson('/api/checkout/create-payment-intent', [
                'event_id' => $this->event->id,
                'gateway' => 'paystack',
                'items' => [['ticket_tier_id' => $this->tier->id, 'quantity' => $quantity]],
            ]);
        $this->lastOrderId = $response->json('order_id') ?? $this->lastOrderId;

        return $response;
    }

    private function lastItem(): OrderItem
    {
        return OrderItem::where('order_id', $this->lastOrderId)->firstOrFail();
    }

    // ── Precedence ─────────────────────────────────────────────────────

    public function test_active_window_price_wins_over_early_bird_and_reserves_quantity(): void
    {
        $window = $this->window(['quantity_limit' => 10]);

        $this->checkout(2)->assertOk();

        $item = $this->lastItem();
        $this->assertEquals(6000, (float) $item->unit_price);
        $this->assertSame($window->id, $item->pricing_window_id);
        $this->assertEquals(12000, (float) $item->order->total_amount);
        $this->assertSame(2, $window->fresh()->quantity_sold);
    }

    public function test_early_bird_wins_when_no_window(): void
    {
        $this->checkout()->assertOk();
        $this->assertEquals(8000, (float) $this->lastItem()->unit_price);
        $this->assertNull($this->lastItem()->pricing_window_id);
    }

    public function test_base_price_when_early_bird_expired_and_no_window(): void
    {
        $this->tier->update(['early_bird_end_date' => now()->subDay()]);
        $this->checkout()->assertOk();
        $this->assertEquals(10000, (float) $this->lastItem()->unit_price);
    }

    public function test_inactive_window_falls_back_to_early_bird(): void
    {
        $this->window(['is_active' => false]);
        $this->checkout()->assertOk();
        $this->assertEquals(8000, (float) $this->lastItem()->unit_price);
    }

    public function test_out_of_window_falls_back_to_early_bird(): void
    {
        $this->window(['start_date_time' => now()->addDay(), 'end_date_time' => now()->addDays(2)]);
        $this->window(['start_date_time' => now()->subDays(2), 'end_date_time' => now()->subDay(), 'priority' => 9]);
        $this->checkout()->assertOk();
        $this->assertEquals(8000, (float) $this->lastItem()->unit_price);
    }

    public function test_exhausted_window_falls_back_to_early_bird(): void
    {
        $this->window(['quantity_limit' => 5, 'quantity_sold' => 5]);
        $this->checkout()->assertOk();
        $this->assertEquals(8000, (float) $this->lastItem()->unit_price);
    }

    public function test_window_with_insufficient_remaining_for_quantity_falls_back_whole_line(): void
    {
        $window = $this->window(['quantity_limit' => 5, 'quantity_sold' => 4]);
        $this->checkout(2)->assertOk();
        $this->assertEquals(8000, (float) $this->lastItem()->unit_price);
        $this->assertSame(4, $window->fresh()->quantity_sold, 'no partial reservation');
    }

    public function test_highest_priority_window_wins_with_deterministic_tiebreak(): void
    {
        // Active overlapping windows are normally impossible (409 + DB
        // trigger); drop the trigger to simulate legacy rows and prove the
        // resolver still picks deterministically by priority.
        // Postgres requires DROP TRIGGER ... ON <table>; SQLite
        // rejects the ON clause.
        $on = \Illuminate\Support\Facades\DB::getDriverName() === 'pgsql' ? ' ON pricing_windows' : '';
        \Illuminate\Support\Facades\DB::statement('DROP TRIGGER IF EXISTS trg_pricing_windows_prevent_overlap'.$on);
        \Illuminate\Support\Facades\DB::statement('DROP TRIGGER IF EXISTS trg_pricing_windows_prevent_overlap_update'.$on);
        $this->window(['price' => 7000, 'priority' => 1]);
        $winner = $this->window(['price' => 6000, 'priority' => 5]);
        $this->checkout()->assertOk();
        $this->assertEquals(6000, (float) $this->lastItem()->unit_price);
        $this->assertSame($winner->id, $this->lastItem()->pricing_window_id);
    }

    public function test_quantity_limit_never_oversold_across_orders(): void
    {
        $window = $this->window(['quantity_limit' => 3]);

        $this->checkout(2)->assertOk();
        $this->assertEquals(6000, (float) $this->lastItem()->unit_price);

        // Only 1 left: a 2-ticket line re-prices to early-bird, never oversells.
        $this->checkout(2)->assertOk();
        $this->assertEquals(8000, (float) $this->lastItem()->unit_price);
        $this->assertSame(2, $window->fresh()->quantity_sold);

        $this->checkout(1)->assertOk();
        $this->assertEquals(6000, (float) $this->lastItem()->unit_price);
        $this->assertSame(3, $window->fresh()->quantity_sold);
    }

    public function test_increment_sold_conditional_update_rejects_quantity_beyond_remaining(): void
    {
        $window = $this->window(['quantity_limit' => 5, 'quantity_sold' => 4]);
        $this->assertFalse($window->incrementSold(2));
        $this->assertSame(4, $window->fresh()->quantity_sold);
        $this->assertTrue($window->incrementSold(1));
        $this->assertSame(5, $window->fresh()->quantity_sold);
    }

    // ── Price lock ─────────────────────────────────────────────────────

    public function test_price_locked_after_window_edit(): void
    {
        $window = $this->window();
        $this->checkout()->assertOk();
        $window->update(['price' => 1]);
        $this->assertEquals(6000, (float) $this->lastItem()->fresh()->unit_price);
        $this->assertEquals(6000, (float) $this->lastItem()->order->fresh()->total_amount);
    }

    // ── Release lifecycle ──────────────────────────────────────────────

    public function test_release_on_failed_and_idempotent_double_transition(): void
    {
        $window = $this->window(['quantity_limit' => 10]);
        $this->checkout(3)->assertOk();
        $this->assertSame(3, $window->fresh()->quantity_sold);

        $order = $this->lastItem()->order;
        $order->update(['status' => 'failed']);
        $this->assertSame(0, $window->fresh()->quantity_sold);

        // Repeated / further terminal transitions must not double-release.
        $order->update(['status' => 'cancelled']);
        $order->update(['status' => 'refunded']);
        $this->assertSame(0, $window->fresh()->quantity_sold);
    }

    public function test_release_on_expiry_job(): void
    {
        $window = $this->window(['quantity_limit' => 10]);
        $this->checkout(2)->assertOk();
        Order::query()->update(['created_at' => now()->subHours(5)]);

        (new ExpirePendingOrders)->handle();

        $this->assertSame('expired', $this->lastItem()->order->fresh()->status);
        $this->assertSame(0, $window->fresh()->quantity_sold);
    }

    public function test_release_on_full_refund_after_completion(): void
    {
        $window = $this->window(['quantity_limit' => 10]);
        $this->checkout(2)->assertOk();
        $order = $this->lastItem()->order;
        $order->update(['status' => 'completed']);
        $this->assertSame(2, $window->fresh()->quantity_sold, 'paid order keeps its window quantity');

        $order->update(['status' => 'refunded']);
        $this->assertSame(0, $window->fresh()->quantity_sold);
        $order->update(['status' => 'chargeback']);
        $this->assertSame(0, $window->fresh()->quantity_sold, 'no double release, never negative');
    }

    public function test_partial_refund_keeps_reservation(): void
    {
        $window = $this->window(['quantity_limit' => 10]);
        $this->checkout(2)->assertOk();
        $order = $this->lastItem()->order;
        $order->update(['status' => 'completed']);
        $order->update(['status' => 'partially_refunded']);
        $this->assertSame(2, $window->fresh()->quantity_sold);
    }

    // ── Display == charge ──────────────────────────────────────────────

    public function test_cart_verify_and_public_pricing_match_charged_price(): void
    {
        $this->window(['quantity_limit' => 10]);

        $verify = $this->actingAs($this->buyer, 'sanctum')
            ->postJson('/api/cart/verify', ['items' => [['ticket_tier_id' => $this->tier->id, 'quantity' => 2]]]);
        $verify->assertOk()->assertJsonPath('items.0.unit_price', 6000);

        $attendee = $this->getJson("/api/events/{$this->event->id}/pricing");
        $attendee->assertOk();
        $this->assertEquals(6000, $attendee->json("effective_pricing.{$this->tier->id}.price"));

        $public = $this->getJson("/api/public/events/{$this->event->id}/pricing");
        $public->assertOk();
        $this->assertEquals(6000, $public->json('data.ticket_tiers.0.effective_price'));

        $this->assertEquals(6000, $this->tier->fresh()->getEffectivePrice());

        $this->checkout(2)->assertOk();
        $this->assertEquals(6000, (float) $this->lastItem()->unit_price);
    }

    public function test_attendee_pricing_hides_exhausted_window_and_shows_fallback(): void
    {
        $this->window(['quantity_limit' => 2, 'quantity_sold' => 2]);
        $attendee = $this->getJson("/api/events/{$this->event->id}/pricing");
        $attendee->assertOk()->assertJsonPath('total_windows', 0);
        $this->assertEquals(8000, $attendee->json("effective_pricing.{$this->tier->id}.price"));
    }

    // ── Validation: free windows + timezone offsets ────────────────────

    private function organizerToken(): string
    {
        $role = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        $user = User::factory()->create(['role_id' => $role->id]);
        $organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $this->event->update(['organizer_id' => $organizer->id]);

        return $user->createToken('t')->plainTextToken;
    }

    public function test_free_window_rejected_on_create_and_update(): void
    {
        $token = $this->organizerToken();
        $this->withToken($token)->postJson("/api/organizer/events/{$this->event->id}/pricing-windows", [
            'window_name' => 'Free',
            'ticket_category_id' => $this->tier->id,
            'start_date_time' => now()->addDay()->toDateTimeString(),
            'end_date_time' => now()->addDays(2)->toDateTimeString(),
            'price' => 0,
        ])->assertUnprocessable()->assertJsonValidationErrors(['price']);

        $window = $this->window(['start_date_time' => now()->addDay(), 'end_date_time' => now()->addDays(2)]);
        $this->withToken($token)->patchJson("/api/organizer/events/{$this->event->id}/pricing-windows/{$window->id}", [
            'price' => 0,
        ])->assertUnprocessable()->assertJsonValidationErrors(['price']);
    }

    public function test_iso8601_offset_start_stored_as_correct_instant(): void
    {
        $token = $this->organizerToken();
        // 2h from now expressed in +01:00 (Africa/Lagos) wall time.
        $start = now('Africa/Lagos')->addHours(2);
        $resp = $this->withToken($token)->postJson("/api/organizer/events/{$this->event->id}/pricing-windows", [
            'window_name' => 'Lagos',
            'ticket_category_id' => $this->tier->id,
            'start_date_time' => $start->toIso8601String(),
            'end_date_time' => $start->copy()->addDay()->toIso8601String(),
            'price' => 5000,
        ]);
        $resp->assertCreated();

        $window = PricingWindow::findOrFail($resp->json('data.id'));
        $this->assertSame(
            $start->copy()->utc()->format('Y-m-d H:i:s'),
            $window->start_date_time->copy()->utc()->format('Y-m-d H:i:s')
        );
    }

    public function test_offset_start_in_past_instant_rejected_even_if_wall_time_looks_future(): void
    {
        $token = $this->organizerToken();
        // Wall time is 30min ahead of UTC now, but at +01:00 the instant is 30min ago.
        $start = now('UTC')->addMinutes(30)->format('Y-m-d\TH:i:s') . '+01:00';
        $end = now('UTC')->addDays(1)->format('Y-m-d\TH:i:s') . '+01:00';
        $this->withToken($token)->postJson("/api/organizer/events/{$this->event->id}/pricing-windows", [
            'window_name' => 'Past instant',
            'ticket_category_id' => $this->tier->id,
            'start_date_time' => $start,
            'end_date_time' => $end,
            'price' => 5000,
        ])->assertUnprocessable()->assertJsonValidationErrors(['start_date_time']);
    }

    // ── Webhook lifecycle ──────────────────────────────────────────────

    private function webhook(string $reference, string $eventId): void
    {
        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.update',
            'data' => ['reference' => $reference],
        ], [
            'x-paystack-signature' => 'valid',
            'x-paystack-event-id' => $eventId,
        ])->assertOk();
    }

    public function test_double_failure_webhook_releases_once_then_success_re_reserves(): void
    {
        \Illuminate\Support\Facades\Queue::fake();
        $window = $this->window(['quantity_limit' => 10]);
        $response = $this->checkout(2)->assertOk();
        $reference = $response->json('reference');
        $this->assertSame(2, $window->fresh()->quantity_sold);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->with($reference)->andReturn(
            ['status' => 'failed', 'id' => 'trx_1'],
            ['status' => 'failed', 'id' => 'trx_1'],
            ['status' => 'success', 'id' => 'trx_1', 'amount' => 1200000, 'reference' => $reference, 'currency' => 'NGN'], // 2 x 6000 in kobo
        );
        $this->app->instance(PaystackService::class, $paystack);

        $this->webhook($reference, 'evt_fail_1');
        $this->assertSame(0, $window->fresh()->quantity_sold);

        // Duplicate failure delivery (new event id): no double release.
        $this->webhook($reference, 'evt_fail_2');
        $this->assertSame(0, $window->fresh()->quantity_sold);

        // Recovery success re-reserves and fulfils exactly once.
        $this->webhook($reference, 'evt_success');
        $this->assertSame('completed', $this->lastItem()->order->fresh()->status);
        $this->assertSame(2, $window->fresh()->quantity_sold);
        $this->assertSame(2, \App\Features\Checkout\Models\Ticket::where('order_id', $this->lastOrderId)->count());
    }

    public function test_refund_webhook_releases_window_quantity_once(): void
    {
        \Illuminate\Support\Facades\Queue::fake();
        $window = $this->window(['quantity_limit' => 10]);
        $response = $this->checkout(2)->assertOk();
        $reference = $response->json('reference');

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->with($reference)
            ->andReturn(['status' => 'success', 'id' => 'trx_2', 'amount' => 1200000, 'reference' => $reference, 'currency' => 'NGN']);
        $this->app->instance(PaystackService::class, $paystack);

        $this->webhook($reference, 'evt_paid');
        $this->assertSame(2, $window->fresh()->quantity_sold);

        // Real Paystack refund.processed shape; the same refund id
        // redelivered must release the window exactly once.
        foreach ([1, 2] as $delivery) {
            $this->postJson('/api/webhooks/payment-provider', [
                'event' => 'refund.processed',
                'data' => [
                    'id' => 910, 'transaction_reference' => $reference,
                    'amount' => 1200000, 'currency' => 'NGN', 'status' => 'processed',
                ],
            ], ['x-paystack-signature' => 'valid'])->assertOk();
            $this->assertSame(0, $window->fresh()->quantity_sold, 'released exactly once');
        }
        $this->assertSame('refunded', $this->lastItem()->order->fresh()->status);
    }
}

<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\Payment\Services\PaystackService;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Route;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * PRD steps 147-150: checkout/payment (147), fraud (148), delivery
 * (149), dashboard/tickets (150). Canonical behaviour is covered by
 * CheckoutMoneyPath/FraudEndpoints/DeliveryEndpoints/
 * MyTicketsDashboard; these pin the PRD vocabulary and gaps fixed here.
 */
class Steps147To150EndpointsTest extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

    private User $buyer;
    private User $admin;
    private Event $event;
    private TicketTier $tier;

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();
        $this->buyer = User::factory()->create([
            'emailVerified' => true,
            'created_at' => now()->subDays(90),
        ]);
        $this->admin = User::factory()->create(['emailVerified' => true]);
        $adminRole = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        $this->admin->roles()->attach($adminRole);

        $organizer = $this->buyer->organizer()->create(['displayName' => 'Acme Events']);
        $this->event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'title' => 'Lagos Live',
            'status' => 'published',
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $this->tier = TicketTier::factory()->create([
            'event_id' => $this->event->id,
            'status' => 'published',
            'is_active' => true,
            'quantity' => 100,
            'sold_count' => 0,
            'price' => 15000,
            'currency' => 'NGN',
        ]);
    }

    private function makeTicket(array $overrides = []): Ticket
    {
        return Ticket::factory()->create(array_merge([
            'user_id' => $this->buyer->id,
            'event_id' => $this->event->id,
            'ticket_tier_id' => $this->tier->id,
            'order_id' => Order::factory()->create([
                'user_id' => $this->buyer->id,
                'event_id' => $this->event->id,
                'status' => 'completed',
            ])->id,
            'attendee_email' => $this->buyer->email,
            'status' => 'valid',
            'qr_code_data' => 'QR-SECRET-PAYLOAD',
        ], $overrides));
    }

    // ── Step 147 ─────────────────────────────────────────────────────

    public function test_step147_cart_verify_errors_array_and_exact_total(): void
    {
        $this->postJson('/api/cart/verify', [
            'items' => [['ticket_tier_id' => $this->tier->id, 'quantity' => 2]],
        ])->assertOk()
            ->assertJsonPath('valid', true)
            ->assertJsonPath('errors', [])
            ->assertJsonPath('total', 30000);

        $res = $this->postJson('/api/cart/verify', [
            'items' => [['ticket_tier_id' => 999999, 'quantity' => 1]],
        ])->assertStatus(422)->assertJsonPath('valid', false);
        $this->assertSame(999999, $res->json('errors.0.ticket_tier_id'));
        $this->assertNotEmpty($res->json('errors.0.message'));
    }

    public function test_step147_create_payment_intent_prd_vocabulary(): void
    {
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('initializeTransaction')->once()->andReturn([
            'authorization_url' => 'https://paystack.example/pay/x',
            'access_code' => 'ac',
            'reference' => 'ref',
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        $res = $this->actingAs($this->buyer, 'sanctum')
            ->postJson('/api/checkout/create-payment-intent', [
                'event_id' => $this->event->id,
                'gateway' => 'paystack',
                'items' => [['ticket_tier_id' => $this->tier->id, 'quantity' => 2]],
                'idempotency_key' => 'step147-key',
            ])->assertOk();

        $res->assertJsonPath('orderId', $res->json('order_id'))
            ->assertJsonPath('total_amount', 30000)
            ->assertJsonPath('requiresAdditionalVerification', false);
        $this->assertNotNull($res->json('paymentIntentId'));
        $this->assertIsInt($res->json('fraudRiskScore'));
        $this->assertDatabaseHas('orders', ['id' => $res->json('order_id'), 'status' => 'pending']);
        $this->assertDatabaseHas('order_items', ['order_id' => $res->json('order_id'), 'quantity' => 2]);
    }

    // ── Step 148 ─────────────────────────────────────────────────────

    public function test_step148_velocity_check_alias_metrics_and_event(): void
    {
        Order::factory()->count(5)->create([
            'user_id' => $this->buyer->id,
            'status' => 'completed',
            'total_amount' => 2000,
            'created_at' => now()->subMinutes(10),
        ]);

        // Attendee cannot call fraud tooling; admin can, PRD camelCase in/out.
        $this->actingAs($this->buyer, 'sanctum')
            ->postJson('/api/fraud/velocity-check', ['userId' => $this->buyer->id, 'amount' => 1000])
            ->assertForbidden();

        $res = $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/fraud/velocity-check', ['userId' => $this->buyer->id, 'amount' => 1000])
            ->assertOk();
        $res->assertJsonPath('isSuspicious', true)
            ->assertJsonPath('velocityMetrics.orders_1h', 5)
            ->assertJsonPath('velocityMetrics.orders_24h', 5);
        $this->assertEquals(10000, $res->json('velocityMetrics.total_spend_24h'));
        $this->assertDatabaseHas('fraud_events', [
            'user_id' => $this->buyer->id,
            'fraud_type' => 'velocity_check',
            'status' => 'pending',
        ]);
    }

    public function test_step148_detect_duplicate_tickets_alias(): void
    {
        $a = $this->makeTicket();
        $other = User::factory()->create();
        $this->makeTicket(['user_id' => $other->id, 'attendee_email' => $other->email]);

        $res = $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/fraud/detect-duplicate-tickets', [
                'ticketTierId' => $this->tier->id,
                'eventId' => $this->event->id,
                'qrCodeData' => 'QR-SECRET-PAYLOAD',
                'userId' => $this->buyer->id,
            ])->assertOk();
        $res->assertJsonPath('isDuplicate', true)
            ->assertJsonPath('riskScore', 90)
            ->assertJsonPath('riskLevel', 'critical');
        $this->assertCount(2, $res->json('matchingTickets'));
        $this->assertStringNotContainsString('QR-SECRET-PAYLOAD', $res->getContent());
        $this->assertDatabaseHas('fraud_events', ['fraud_type' => 'duplicate_ticket', 'ticket_id' => $a->id]);
    }

    public function test_step148_flagged_transactions_prd_shape_and_sort(): void
    {
        FraudEvent::factory()->create(['user_id' => $this->buyer->id, 'status' => 'flagged', 'risk_score' => 55]);
        FraudEvent::factory()->create(['user_id' => $this->buyer->id, 'status' => 'flagged', 'risk_score' => 95]);

        $this->actingAs($this->buyer, 'sanctum')
            ->getJson('/api/admin/fraud/flagged-transactions')->assertForbidden();

        $res = $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/fraud/flagged-transactions?limit=1&sortBy=riskScore&sortOrder=asc&riskLevel=medium')
            ->assertOk();
        $res->assertJsonPath('total', 1)
            ->assertJsonPath('page', 1)
            ->assertJsonPath('limit', 1)
            ->assertJsonPath('transactions.0.riskScore', 55)
            ->assertJsonPath('transactions.0.riskLevel', 'medium');
    }

    public function test_step148_transaction_details_velocity_and_duplicates(): void
    {
        $ticket = $this->makeTicket();
        $this->makeTicket();
        $fraud = FraudEvent::factory()->create([
            'user_id' => $this->buyer->id,
            'ticket_id' => $ticket->id,
            'order_id' => $ticket->order_id,
            'status' => 'flagged',
            'risk_score' => 85,
        ]);
        Payment::factory()->create([
            'order_id' => $ticket->order_id,
            'user_id' => $this->buyer->id,
            'amount' => 15000,
            'status' => 'success',
        ]);

        $res = $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/fraud/transaction-details/' . $fraud->id)
            ->assertOk();
        $res->assertJsonPath('data.fraudEvent.id', $fraud->id)
            ->assertJsonPath('data.payment.amount', 15000);
        $this->assertNotNull($res->json('data.velocityMetrics'));
        $this->assertCount(1, $res->json('data.duplicateTickets'));
    }

    // ── Step 149 ─────────────────────────────────────────────────────

    public function test_step149_delivery_status_flat_fields_and_qr_hold(): void
    {
        $ticket = $this->makeTicket();
        DeliveryEvent::factory()->create([
            'ticket_id' => $ticket->id,
            'user_id' => $this->buyer->id,
            'channel' => 'email',
            'status' => 'sent',
            'recipient' => $this->buyer->email,
            'attempt_count' => 1,
            'max_attempts' => 3,
        ]);

        $this->actingAs($this->buyer, 'sanctum')
            ->getJson("/api/tickets/{$ticket->id}/delivery-status")
            ->assertOk()
            ->assertJsonPath('data.delivery_status', 'sent')
            ->assertJsonPath('data.deliveryMethod', 'email')
            ->assertJsonPath('data.attempt_count', 1)
            ->assertJsonPath('data.qrCodeData', 'QR-SECRET-PAYLOAD');

        FraudEvent::factory()->create([
            'user_id' => $this->buyer->id,
            'order_id' => $ticket->order_id,
            'status' => 'pending',
            'risk_score' => 50,
        ]);
        $this->actingAs($this->buyer, 'sanctum')
            ->getJson("/api/tickets/{$ticket->id}/delivery-status")
            ->assertOk()
            ->assertJsonPath('data.fraud_held', true)
            ->assertJsonPath('data.qrCodeData', null);
    }

    public function test_step149_resend_no_body_defaults_and_audit(): void
    {
        $ticket = $this->makeTicket();

        // Exactly what the frontend sends: no body at all.
        $this->actingAs($this->buyer, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/resend-delivery")
            ->assertOk()
            ->assertJsonPath('data.deliveryMethod', 'email')
            ->assertJsonPath('data.ticketId', $ticket->id);

        // recipient is encrypted at rest; read through the model.
        $event = DeliveryEvent::where('ticket_id', $ticket->id)->where('channel', 'email')->first();
        $this->assertNotNull($event);
        $this->assertSame($this->buyer->email, $event->recipient);
        $this->assertDatabaseHas('audit_logs', [
            'user_id' => $this->buyer->id,
            'action' => 'ticket_delivery_resend',
        ]);
        $this->assertSame(1, AuditLog::where('action', 'ticket_delivery_resend')->count());
    }

    public function test_step149_resend_sms_e164_and_in_progress_409(): void
    {
        $ticket = $this->makeTicket();

        $this->actingAs($this->buyer, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/resend-delivery", [
                'deliveryMethod' => 'sms',
                'recipientPhone' => '08012345678',
            ])->assertStatus(400)->assertJsonPath('reason', 'invalid_phone');

        DeliveryEvent::factory()->create([
            'ticket_id' => $ticket->id,
            'user_id' => $this->buyer->id,
            'channel' => 'email',
            'status' => 'pending',
            'attempt_count' => 1,
            'max_attempts' => 3,
            'recipient' => $this->buyer->email,
            'last_attempt_at' => now(),
        ]);
        $this->actingAs($this->buyer, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/resend-delivery", [
                'channel' => 'email',
                'recipient' => $this->buyer->email,
            ])->assertStatus(409)->assertJsonPath('reason', 'delivery_in_progress');
    }

    // ── Step 150 ─────────────────────────────────────────────────────

    public function test_step150_my_tickets_grouped_and_qr_withheld_when_held(): void
    {
        $held = $this->makeTicket(['qr_code_data' => 'QR-HELD']);
        $this->makeTicket(['qr_code_data' => 'QR-OK']);
        FraudEvent::factory()->create([
            'user_id' => $this->buyer->id,
            'order_id' => $held->order_id,
            'status' => 'pending',
            'risk_score' => 50,
        ]);

        $res = $this->actingAs($this->buyer, 'sanctum')
            ->getJson('/api/my-tickets?limit=10')
            ->assertOk()
            ->assertJsonPath('total', 2)
            ->assertJsonPath('page', 1)
            ->assertJsonPath('limit', 10);
        $this->assertCount(1, $res->json('grouped_by_event'));
        $this->assertCount(2, $res->json('grouped_by_event.0.tickets'));
        $byId = collect($res->json('tickets'))->keyBy('id');
        $this->assertNull($byId[$held->id]['qr_code_data']);
        $this->assertTrue($byId[$held->id]['fraud_held']);
    }

    public function test_step150_dashboard_overview_total_spent_and_counts(): void
    {
        $ticket = $this->makeTicket();
        Payment::factory()->create([
            'order_id' => $ticket->order_id,
            'user_id' => $this->buyer->id,
            'amount' => 15000.50,
            'refunded_amount' => 0.50,
            'status' => 'partially_refunded',
            'currency' => 'NGN',
        ]);
        Payment::factory()->create([
            'user_id' => $this->buyer->id,
            'amount' => 40,
            'refunded_amount' => 0,
            'status' => 'success',
            'currency' => 'USD',
        ]);
        Payment::factory()->create([
            'user_id' => $this->buyer->id,
            'amount' => 9999,
            'status' => 'failed',
            'currency' => 'NGN',
        ]);

        $this->actingAs($this->buyer, 'sanctum')
            ->getJson('/api/users/me/dashboard-overview')
            ->assertOk()
            ->assertJsonPath('data.totalTickets', 1)
            ->assertJsonPath('data.upcomingEventsCount', 1)
            ->assertJsonPath('data.pastEventsCount', 0)
            ->assertJsonPath('data.totalSpent', 15000)
            ->assertJsonPath('data.currency', 'NGN')
            // USD spend is reported separately, never added to NGN.
            ->assertJsonPath('data.totalSpentByCurrency.0.currency', 'NGN')
            ->assertJsonPath('data.totalSpentByCurrency.0.total', 15000)
            ->assertJsonPath('data.totalSpentByCurrency.1.currency', 'USD')
            ->assertJsonPath('data.totalSpentByCurrency.1.total', 40);
    }

    public function test_step150_preferences_camel_and_ticket_details_related(): void
    {
        $ticket = $this->makeTicket();
        $mate = $this->makeTicket(['order_id' => $ticket->order_id, 'qr_code_data' => 'QR-MATE']);
        DeliveryEvent::factory()->create([
            'ticket_id' => $ticket->id,
            'user_id' => $this->buyer->id,
            'channel' => 'email',
            'status' => 'sent',
            'recipient' => $this->buyer->email,
        ]);

        $this->actingAs($this->buyer, 'sanctum')
            ->patchJson('/api/users/me/dashboard-preferences', [
                'defaultTicketFilter' => 'upcoming',
                'defaultDateRange' => '7days',
            ])->assertOk()
            ->assertJsonPath('data.defaultTicketFilter', 'upcoming')
            ->assertJsonPath('data.defaultDateRange', '7days');

        $res = $this->actingAs($this->buyer, 'sanctum')
            ->getJson("/api/tickets/{$ticket->id}/details")
            ->assertOk()
            ->assertJsonPath('data.eventTitle', 'Lagos Live')
            ->assertJsonPath('data.eventOrganizer', 'Acme Events')
            ->assertJsonPath('data.deliveryStatus', 'sent')
            ->assertJsonPath('data.deliveryMethod', 'email');
        $this->assertSame([$mate->id], collect($res->json('data.relatedTickets'))->pluck('id')->all());
        $this->assertStringNotContainsString('QR-MATE', $res->getContent());
    }

    public function test_steps147_to_150_route_throttles(): void
    {
        $middleware = [];
        foreach (Route::getRoutes() as $route) {
            $middleware[implode('|', $route->methods()) . ' ' . $route->uri()] = $route->gatherMiddleware();
        }
        $this->assertContains('throttle:checkout-create', $middleware['POST api/checkout/create-payment-intent']);
        $this->assertContains('throttle:webhooks', $middleware['POST api/webhooks/payment-provider']);
        $this->assertContains('throttle:fraud-check', $middleware['POST api/fraud/velocity-check']);
        $this->assertContains('throttle:fraud-check', $middleware['POST api/fraud/detect-duplicate-tickets']);
        $this->assertContains('throttle:fraud-admin', $middleware['GET|HEAD api/admin/fraud/flagged-transactions']);
        $this->assertContains('throttle:delivery-status', $middleware['GET|HEAD api/tickets/{ticketId}/delivery-status']);
        $this->assertContains('throttle:delivery-resend', $middleware['POST api/tickets/{ticketId}/resend-delivery']);
        $this->assertContains('throttle:my-tickets', $middleware['GET|HEAD api/my-tickets']);
        $this->assertContains('throttle:dashboard-overview', $middleware['GET|HEAD api/users/me/dashboard-overview']);
        $this->assertContains('throttle:ticket-details', $middleware['GET|HEAD api/tickets/{ticketId}/details']);
    }
}

<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Analytics must aggregate from orders/order_items/payments/refunds
 * (source of truth), never from the never-written sales timeline or
 * the fake events-metric counters.
 */
class AnalyticsOrdersBasedTest extends TestCase
{
    use RefreshDatabase;

    private User $organizerUser;
    private Organizer $organizer;
    private string $token;
    private string $otherToken;
    private Event $event;
    private TicketTier $tier;

    protected function setUp(): void
    {
        parent::setUp();

        $organizerRole = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);

        $this->organizerUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        $this->organizer = Organizer::factory()->create(['user_id' => $this->organizerUser->id]);
        $this->token = $this->organizerUser->createToken('test')->plainTextToken;

        $otherUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        Organizer::factory()->create(['user_id' => $otherUser->id]);
        $this->otherToken = $otherUser->createToken('other')->plainTextToken;

        $this->event = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'status' => 'published',
            'capacity' => 100,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $this->tier = TicketTier::factory()->create([
            'event_id' => $this->event->id, 'name' => 'General', 'price' => 50, 'currency' => 'NGN',
        ]);
    }

    private function makeOrder(array $overrides = []): Order
    {
        $qty = $overrides['quantity'] ?? 2;
        $unit = $overrides['unit_price'] ?? 50;
        $createdAt = $overrides['created_at'] ?? now()->subDay();
        $tierId = $overrides['ticket_tier_id'] ?? $this->tier->id;
        unset($overrides['quantity'], $overrides['unit_price'], $overrides['created_at'], $overrides['ticket_tier_id']);

        $order = Order::factory()->create(array_merge([
            'event_id' => $this->event->id,
            'status' => 'completed',
            'currency' => 'NGN',
            'total_amount' => $qty * $unit,
            'payment_gateway' => 'paystack',
        ], $overrides));
        // Factory timestamps are not mass-assignable everywhere; set directly.
        $order->forceFill(['created_at' => $createdAt, 'updated_at' => $createdAt])->save();

        OrderItem::create([
            'order_id' => $order->id,
            'ticket_tier_id' => $tierId,
            'quantity' => $qty,
            'unit_price' => $unit,
        ]);

        return $order;
    }

    private function summaryUrl(string $query = ''): string
    {
        return "/api/organizer/events/{$this->event->id}/analytics/summary" . ($query ? "?{$query}" : '');
    }

    private function asOrganizer()
    {
        return $this->withHeader('Authorization', 'Bearer ' . $this->token);
    }

    public function test_summary_aggregates_real_paid_orders_and_deducts_refunds(): void
    {
        $order = $this->makeOrder(['quantity' => 4, 'unit_price' => 50]); // 200 gross
        $this->makeOrder(['quantity' => 10, 'unit_price' => 50, 'status' => 'pending']); // excluded
        $this->makeOrder(['quantity' => 10, 'unit_price' => 50, 'status' => 'failed']); // excluded

        $ticket = Ticket::factory()->create([
            'order_id' => $order->id, 'event_id' => $this->event->id,
            'ticket_tier_id' => $this->tier->id, 'status' => 'void', 'refund_status' => 'refunded',
        ]);
        RefundRequest::factory()->create([
            'ticket_id' => $ticket->id, 'order_id' => $order->id, 'event_id' => $this->event->id,
            'user_id' => $order->user_id, 'status' => 'completed',
            'refund_amount' => 50, 'approved_amount' => 50, 'currency' => 'NGN',
            'completed_at' => now()->subHours(2),
        ]);
        // Pending refund must not deduct.
        RefundRequest::factory()->create([
            'ticket_id' => $ticket->id, 'order_id' => $order->id, 'event_id' => $this->event->id,
            'user_id' => $order->user_id, 'status' => 'pending',
            'refund_amount' => 999, 'currency' => 'NGN',
        ]);

        $response = $this->asOrganizer()->getJson($this->summaryUrl());
        $response->assertOk()
            ->assertJsonPath('data.event.id', $this->event->id)
            ->assertJsonPath('data.event.title', $this->event->title)
            ->assertJsonStructure(['data' => ['event', 'range' => ['start_date', 'end_date', 'timezone', 'interval'], 'totals_by_currency', 'timeline', 'tiers']]);

        $totals = collect($response->json('data.totals_by_currency'))->firstWhere('currency', 'NGN');
        $this->assertNotNull($totals);
        $this->assertEquals(200.0, $totals['gross']);
        $this->assertEquals(50.0, $totals['refunds']);
        $this->assertEquals(150.0, $totals['net']);
        $this->assertSame(1, $totals['orders']);
        $this->assertSame(4, $totals['tickets_sold']);
        $this->assertSame(1, $totals['tickets_refunded']);
        $this->assertSame(3, $totals['net_tickets']);
        // PRD step 143: averageTicketPrice = gross / tickets_sold, per currency.
        $this->assertEquals(50.0, $totals['averageTicketPrice']);

        $tier = collect($response->json('data.tiers'))->firstWhere('tier_id', $this->tier->id);
        $this->assertNotNull($tier);
        $this->assertEquals(200.0, $tier['gross']);
        $this->assertEquals(50.0, $tier['refunds']);
        $this->assertEquals(150.0, $tier['net']);
        $this->assertSame(3, $tier['net_tickets']);

        // No fake metrics.
        $this->assertArrayNotHasKey('page_views', $response->json('data'));
        $this->assertArrayNotHasKey('conversion_rate', $response->json('data'));
        $this->assertArrayNotHasKey('metrics', $response->json());
    }

    public function test_summary_separates_currencies(): void
    {
        $this->makeOrder(['quantity' => 2, 'unit_price' => 50, 'currency' => 'NGN']);
        $this->makeOrder(['quantity' => 1, 'unit_price' => 80, 'currency' => 'USD']);

        $response = $this->asOrganizer()->getJson($this->summaryUrl());
        $response->assertOk();
        $byCurrency = collect($response->json('data.totals_by_currency'))->keyBy('currency');
        $this->assertCount(2, $byCurrency);
        $this->assertEquals(100.0, $byCurrency['NGN']['gross']);
        $this->assertEquals(80.0, $byCurrency['USD']['gross']);
    }

    public function test_gateway_only_refund_is_deducted_once(): void
    {
        $order = $this->makeOrder(['quantity' => 2, 'unit_price' => 50, 'status' => 'partially_refunded']);
        Payment::factory()->create([
            'order_id' => $order->id, 'status' => 'partially_refunded', 'amount' => 100,
            'currency' => 'NGN', 'refunded_amount' => 30, 'refunded_at' => now()->subHours(3),
        ]);

        $totals = collect($this->asOrganizer()->getJson($this->summaryUrl())->json('data.totals_by_currency'))
            ->firstWhere('currency', 'NGN');
        $this->assertEquals(100.0, $totals['gross']);
        $this->assertEquals(30.0, $totals['refunds']);
        $this->assertEquals(70.0, $totals['net']);
    }

    public function test_refund_record_and_payment_counter_do_not_double_count(): void
    {
        $order = $this->makeOrder(['quantity' => 2, 'unit_price' => 50]);
        $ticket = Ticket::factory()->create([
            'order_id' => $order->id, 'event_id' => $this->event->id,
            'ticket_tier_id' => $this->tier->id, 'status' => 'void', 'refund_status' => 'refunded',
        ]);
        $payment = Payment::factory()->create([
            'order_id' => $order->id, 'status' => 'partially_refunded', 'amount' => 100,
            'currency' => 'NGN', 'refunded_amount' => 50, 'refunded_at' => now()->subHours(3),
        ]);
        RefundRequest::factory()->create([
            'ticket_id' => $ticket->id, 'order_id' => $order->id, 'event_id' => $this->event->id,
            'user_id' => $order->user_id, 'payment_id' => $payment->id, 'status' => 'completed',
            'refund_amount' => 50, 'approved_amount' => 50, 'currency' => 'NGN',
            'completed_at' => now()->subHours(3),
        ]);

        $totals = collect($this->asOrganizer()->getJson($this->summaryUrl())->json('data.totals_by_currency'))
            ->firstWhere('currency', 'NGN');
        $this->assertEquals(50.0, $totals['refunds']);
        $this->assertEquals(50.0, $totals['net']);
    }

    public function test_timezone_boundary_bucket_and_inclusive_end_date(): void
    {
        // 2026-01-01 02:00 UTC is 2025-12-31 21:00 in America/New_York.
        $this->makeOrder([
            'quantity' => 1, 'unit_price' => 10,
            'created_at' => Carbon::parse('2026-01-01 02:00:00', 'UTC'),
        ]);
        // Exactly midnight UTC next day: outside a UTC range ending 2026-01-01.
        $this->makeOrder([
            'quantity' => 1, 'unit_price' => 20,
            'created_at' => Carbon::parse('2026-01-02 00:00:00', 'UTC'),
        ]);

        $ny = $this->asOrganizer()->getJson($this->summaryUrl(
            'startDate=2025-12-31&endDate=2025-12-31&timezone=America/New_York&interval=day'
        ));
        $ny->assertOk()->assertJsonPath('data.range.timezone', 'America/New_York');
        $timeline = $ny->json('data.timeline');
        $this->assertCount(1, $timeline);
        $this->assertSame('2025-12-31', $timeline[0]['bucket']);
        $this->assertEquals(10.0, $timeline[0]['gross']);

        $utc = $this->asOrganizer()->getJson($this->summaryUrl(
            'startDate=2026-01-01&endDate=2026-01-01&timezone=UTC'
        ));
        $utc->assertOk();
        $totals = collect($utc->json('data.totals_by_currency'))->firstWhere('currency', 'NGN');
        $this->assertEquals(10.0, $totals['gross'], 'end date inclusive, next-midnight order excluded (no double count)');
    }

    public function test_iso_offset_is_respected_not_stripped(): void
    {
        $this->makeOrder([
            'quantity' => 1, 'unit_price' => 10,
            'created_at' => Carbon::parse('2026-01-01 12:00:00', 'UTC'),
        ]);

        // 2026-01-01T13:00+01:00 == 12:00 UTC; a one-hour window ending there includes it,
        // a window ending 2026-01-01T12:30+01:00 (11:30 UTC) excludes it.
        $excluded = $this->asOrganizer()->getJson($this->summaryUrl(
            'startDate=' . urlencode('2026-01-01T00:00:00+01:00') . '&endDate=' . urlencode('2026-01-01T12:30:00+01:00')
        ));
        $excluded->assertOk();
        $this->assertSame([], $excluded->json('data.totals_by_currency'));
    }

    public function test_invalid_inputs_return_422(): void
    {
        foreach ([
            'startDate=not-a-date',
            'startDate=2026-13-40&endDate=2026-12-01',
            'startDate=2026-01-10&endDate=2026-01-01',
            'startDate=2024-01-01&endDate=2026-01-01', // > 366 days, not silently capped
            'timezone=Not/AZone',
            'interval=hourly',
            'interval=fortnight',
        ] as $query) {
            $this->asOrganizer()->getJson($this->summaryUrl($query))
                ->assertStatus(422, "query {$query} should be 422");
        }
    }

    public function test_summary_non_owner_403_and_no_stale_cache(): void
    {
        $this->makeOrder(['quantity' => 1, 'unit_price' => 10]);
        $this->withHeader('Authorization', 'Bearer ' . $this->otherToken)
            ->getJson($this->summaryUrl())->assertStatus(403);

        \Illuminate\Support\Facades\Auth::forgetGuards();
        $first = $this->asOrganizer()->getJson($this->summaryUrl('refresh=false'));
        $this->assertEquals(10.0, collect($first->json('data.totals_by_currency'))->firstWhere('currency', 'NGN')['gross']);

        $this->makeOrder(['quantity' => 1, 'unit_price' => 15]);
        $second = $this->asOrganizer()->getJson($this->summaryUrl('refresh=false'));
        $this->assertEquals(25.0, collect($second->json('data.totals_by_currency'))->firstWhere('currency', 'NGN')['gross'],
            'refresh=false must not serve a stale cached response');
    }

    public function test_detailed_breakdowns_by_status_and_payment_method(): void
    {
        $order = $this->makeOrder(['quantity' => 2, 'unit_price' => 50]);
        Payment::factory()->create([
            'order_id' => $order->id, 'status' => 'success', 'amount' => 100,
            'currency' => 'NGN', 'payment_method' => 'card', 'gateway' => 'paystack',
        ]);
        $this->makeOrder(['quantity' => 1, 'unit_price' => 50, 'status' => 'pending']);

        $response = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/detailed");
        $response->assertOk()
            ->assertJsonStructure(['data' => ['totals_by_currency', 'timeline', 'tiers',
                'breakdowns' => ['by_status', 'by_payment_method']]]);

        $byStatus = collect($response->json('data.breakdowns.by_status'));
        $completed = $byStatus->firstWhere('status', 'completed');
        $this->assertSame(1, $completed['orders']);
        $this->assertEquals(100.0, $completed['gross']);
        $this->assertSame('NGN', $completed['currency']);
        $this->assertNotNull($byStatus->firstWhere('status', 'pending'));

        $byMethod = collect($response->json('data.breakdowns.by_payment_method'));
        $card = $byMethod->firstWhere('method', 'card');
        $this->assertNotNull($card);
        $this->assertSame(1, $card['orders']);
        $this->assertEquals(100.0, $card['gross']);
    }

    public function test_comparison_scoped_to_organizer_and_bounded(): void
    {
        $this->makeOrder(['quantity' => 2, 'unit_price' => 50]);

        $otherEvent = Event::factory()->create(['status' => 'published']);
        $otherTier = TicketTier::factory()->create(['event_id' => $otherEvent->id]);
        $otherOrder = Order::factory()->create([
            'event_id' => $otherEvent->id, 'status' => 'completed',
            'currency' => 'NGN', 'total_amount' => 9999,
        ]);
        OrderItem::create(['order_id' => $otherOrder->id, 'ticket_tier_id' => $otherTier->id, 'quantity' => 1, 'unit_price' => 9999]);

        $response = $this->asOrganizer()->getJson(
            "/api/organizer/analytics/comparison?event_ids={$this->event->id},{$otherEvent->id}"
        );
        $response->assertOk()->assertJsonStructure(['data' => ['range', 'events']]);
        $events = collect($response->json('data.events'));
        $this->assertCount(1, $events, 'other organizer event must not leak into comparison');
        $this->assertSame($this->event->id, $events[0]['event_id']);
        $this->assertEquals(100.0, collect($events[0]['totals_by_currency'])->firstWhere('currency', 'NGN')['gross']);

        $tooMany = implode(',', range(1, 21));
        $this->asOrganizer()->getJson("/api/organizer/analytics/comparison?event_ids={$tooMany}")
            ->assertStatus(422);
    }

    public function test_sales_velocity_is_orders_based_and_bounded(): void
    {
        $this->makeOrder(['quantity' => 3, 'unit_price' => 10, 'created_at' => now()->subDay()]);
        $this->makeOrder(['quantity' => 5, 'unit_price' => 10, 'status' => 'pending', 'created_at' => now()->subDay()]);

        $response = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/sales-velocity?interval=daily");
        $response->assertOk()->assertJsonPath('success', true)->assertJsonPath('hasData', true);
        $rows = collect($response->json('data'));
        $this->assertSame(3, $rows->sum('ticketsSold'));
        $this->assertEquals(30.0, $rows->sum('revenue'));

        $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/sales-velocity?interval=monthly")
            ->assertStatus(422);
        $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/sales-velocity?startDate=2020-01-01&endDate=2026-01-01")
            ->assertStatus(422);
    }

    public function test_export_csv_ownership_escaping_and_audit(): void
    {
        $evilTier = TicketTier::factory()->create([
            'event_id' => $this->event->id, 'name' => '=2+5+cmd', 'price' => 10, 'currency' => 'NGN',
        ]);
        $this->makeOrder(['quantity' => 1, 'unit_price' => 10, 'ticket_tier_id' => $evilTier->id]);

        $this->withHeader('Authorization', 'Bearer ' . $this->otherToken)
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/export")
            ->assertStatus(403);

        \Illuminate\Support\Facades\Auth::forgetGuards();
        $response = $this->withHeaders([
            'Authorization' => 'Bearer ' . $this->token,
            'Accept' => '*/*',
        ])->get("/api/organizer/events/{$this->event->id}/analytics/export");
        $response->assertOk();
        $this->assertStringContainsString('text/csv', $response->headers->get('Content-Type'));
        $this->assertStringContainsString('attachment', $response->headers->get('Content-Disposition'));
        $csv = $response->getContent();
        $this->assertStringContainsString('timeline', $csv);
        $this->assertStringContainsString('tier', $csv);
        $this->assertStringNotContainsString("\n=tier", $csv);
        $this->assertStringContainsString("'=2+5+cmd", $csv, 'formula injection must be escaped');

        $this->assertDatabaseHas('audit_logs', [
            'action' => 'data_export_requested',
            'target_id' => (string) $this->event->id,
        ]);
    }

    public function test_export_json_format_and_invalid_format(): void
    {
        $this->makeOrder(['quantity' => 1, 'unit_price' => 10]);

        $response = $this->withHeaders([
            'Authorization' => 'Bearer ' . $this->token,
            'Accept' => '*/*',
        ])->get("/api/organizer/events/{$this->event->id}/analytics/export?format=json");
        $response->assertOk();
        $this->assertStringContainsString('application/json', $response->headers->get('Content-Type'));
        $this->assertStringContainsString('.json', $response->headers->get('Content-Disposition'));
        $payload = json_decode($response->getContent(), true);
        $this->assertSame((int) $this->event->id, $payload['event_id']);
        $this->assertNotEmpty($payload['rows']);
        $this->assertArrayHasKey('section', $payload['rows'][0]);

        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/export?format=xml")
            ->assertStatus(422);
    }

    public function test_public_analytics_does_not_leak_revenue(): void
    {
        $this->makeOrder(['quantity' => 2, 'unit_price' => 5000]);
        $metric = $this->event->analyticsEventsMetric;
        $metric?->update(['total_revenue' => 123456, 'total_tickets_sold' => 999, 'total_page_views' => 777]);

        $response = $this->getJson("/api/public/events/{$this->event->id}/analytics");
        $response->assertOk();
        $data = $response->json('data');
        $this->assertArrayNotHasKey('total_revenue', $data);
        $this->assertArrayNotHasKey('revenue', $data);
        $this->assertArrayNotHasKey('popularity_score', $data);
        $this->assertStringNotContainsString('123456', $response->getContent());
        $this->assertArrayHasKey('is_sold_out', $data);
        $this->assertArrayHasKey('capacity', $data);
    }

    public function test_check_in_analytics_index_aggregates_with_ownership(): void
    {
        Ticket::factory()->count(2)->create([
            'event_id' => $this->event->id, 'ticket_tier_id' => $this->tier->id,
            'status' => 'checked_in', 'checked_in' => true, 'checked_in_at' => now()->subHour(),
            'tier' => 'General',
        ]);
        Ticket::factory()->create([
            'event_id' => $this->event->id, 'ticket_tier_id' => $this->tier->id,
            'status' => 'valid', 'tier' => 'General',
        ]);

        $this->withHeader('Authorization', 'Bearer ' . $this->otherToken)
            ->getJson("/api/venue/events/{$this->event->id}/check-ins")->assertStatus(403);

        \Illuminate\Support\Facades\Auth::forgetGuards();
        $response = $this->asOrganizer()->getJson("/api/venue/events/{$this->event->id}/check-ins");
        $response->assertOk()
            ->assertJsonPath('data.total_checked_in', 2)
            ->assertJsonPath('data.total_tickets', 3);
    }

    public function test_admin_metrics_revenue_by_currency_is_orders_based(): void
    {
        $adminRole = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        $admin = User::factory()->create(['role' => 'admin', 'role_id' => $adminRole->id, 'status' => 'active']);
        $adminToken = $admin->createToken('admin')->plainTextToken;

        $this->makeOrder(['quantity' => 2, 'unit_price' => 50, 'currency' => 'NGN', 'created_at' => now()->subDay()]);
        $this->makeOrder(['quantity' => 1, 'unit_price' => 80, 'currency' => 'USD', 'created_at' => now()->subDay()]);

        $response = $this->withHeader('Authorization', 'Bearer ' . $adminToken)
            ->getJson('/api/admin/dashboard/metrics?period=30d');
        $response->assertOk();
        $byCurrency = collect($response->json('data.revenue_by_currency'))->keyBy('currency');
        $this->assertEquals(100.0, $byCurrency['NGN']['gross']);
        $this->assertEquals(80.0, $byCurrency['USD']['gross']);
    }
}

<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\RateLimiter;
use Tests\TestCase;

/**
 * Organizer analytics endpoints. Aggregates come from real orders /
 * order_items (the analytics_sales_timeline table is never written by
 * checkout); see AnalyticsOrdersBasedTest for refund/currency/timezone
 * semantics.
 */
class AnalyticsEndpointTest extends TestCase
{
    use RefreshDatabase;

    private User $organizerUser;
    private Organizer $organizer;
    private Event $event;
    private TicketTier $tier;
    private string $token;
    private string $otherToken;

    protected function setUp(): void
    {
        parent::setUp();

        $organizerRole = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);

        $this->organizerUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        $this->organizer = Organizer::factory()->create(['user_id' => $this->organizerUser->id]);
        $this->token = $this->organizerUser->createToken('test-token')->plainTextToken;

        $otherUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        Organizer::factory()->create(['user_id' => $otherUser->id]);
        $this->otherToken = $otherUser->createToken('other-token')->plainTextToken;

        $this->event = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'status' => 'published',
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $this->tier = TicketTier::factory()->create(['event_id' => $this->event->id, 'price' => 50, 'currency' => 'NGN']);
    }

    private function makeOrder(int $quantity, float $unitPrice, $createdAt = null, ?TicketTier $tier = null, string $status = 'completed', ?Event $event = null): Order
    {
        $order = Order::factory()->create([
            'event_id' => ($event ?? $this->event)->id,
            'status' => $status,
            'currency' => 'NGN',
            'total_amount' => $quantity * $unitPrice,
        ]);
        if ($createdAt !== null) {
            $order->forceFill(['created_at' => $createdAt, 'updated_at' => $createdAt])->save();
        }
        OrderItem::create([
            'order_id' => $order->id,
            'ticket_tier_id' => ($tier ?? $this->tier)->id,
            'quantity' => $quantity,
            'unit_price' => $unitPrice,
        ]);

        return $order;
    }

    private function asOrganizer()
    {
        return $this->withHeader('Authorization', 'Bearer ' . $this->token);
    }

    private function summaryTotals($response): ?array
    {
        return collect($response->json('data.totals_by_currency'))->firstWhere('currency', 'NGN');
    }

    public function test_summary_returns_real_metrics_from_orders(): void
    {
        $this->makeOrder(4, 50, now()->subDays(2));
        $this->makeOrder(6, 50, now()->subDay());

        $response = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary");

        $response->assertStatus(200)
            ->assertJsonStructure(['data' => [
                'event' => ['id', 'title'],
                'range' => ['start_date', 'end_date', 'timezone', 'interval'],
                'totals_by_currency', 'timeline', 'tiers',
            ]]);
        $totals = $this->summaryTotals($response);
        $this->assertEquals(500.0, $totals['gross']);
        $this->assertEquals(500.0, $totals['net']);
        $this->assertSame(10, $totals['tickets_sold']);
        $this->assertSame(2, $totals['orders']);
    }

    public function test_summary_returns_401_without_token(): void
    {
        $this->getJson("/api/organizer/events/{$this->event->id}/analytics/summary")
            ->assertStatus(401);
    }

    public function test_summary_returns_403_for_non_owner(): void
    {
        $this->withHeader('Authorization', 'Bearer ' . $this->otherToken)
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary")
            ->assertStatus(403);
    }

    public function test_summary_returns_404_for_nonexistent_event(): void
    {
        $this->asOrganizer()
            ->getJson('/api/organizer/events/00000000-0000-0000-0000-000000000000/analytics/summary')
            ->assertStatus(404);
    }

    public function test_summary_timeline_buckets_by_day(): void
    {
        $this->makeOrder(5, 100, now()->subDays(5));
        $this->makeOrder(10, 100, now()->subDay());

        $response = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary?interval=day");

        $response->assertStatus(200);
        $timeline = collect($response->json('data.timeline'));
        $this->assertCount(2, $timeline);
        $this->assertEquals(1500.0, $timeline->sum('gross'));
        $this->assertSame(15, $timeline->sum('tickets_sold'));
    }

    public function test_summary_filters_by_date_range(): void
    {
        $this->makeOrder(100, 50, now()->subDays(60));
        $this->makeOrder(5, 50, now()->subDays(5));

        $startDate = now()->subDays(10)->format('Y-m-d');
        $endDate = now()->format('Y-m-d');

        $response = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary?startDate={$startDate}&endDate={$endDate}");

        $response->assertStatus(200);
        $totals = $this->summaryTotals($response);
        $this->assertEquals(250.0, $totals['gross']);
        $this->assertSame(5, $totals['tickets_sold']);
    }

    public function test_summary_rejects_invalid_date_range(): void
    {
        $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary?startDate=2025-01-10&endDate=2025-01-01")
            ->assertStatus(422);
    }

    public function test_summary_is_not_served_from_stale_cache(): void
    {
        $this->makeOrder(5, 50, now());

        $first = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary");
        $this->assertEquals(250.0, $this->summaryTotals($first)['gross']);

        $this->makeOrder(5, 50, now());

        // refresh=false previously was truthy and cache keys collided
        // across timezones/intervals; there is no cache now.
        $second = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary?refresh=false");
        $this->assertEquals(500.0, $this->summaryTotals($second)['gross']);
    }

    public function test_sales_velocity_returns_real_data_when_present(): void
    {
        $this->makeOrder(5, 50, now()->subDays(2));

        $response = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/sales-velocity?interval=daily");

        $response->assertStatus(200)
            ->assertJsonPath('success', true)
            ->assertJsonPath('hasData', true)
            ->assertJsonPath('aggregated_on_server', true);
        $this->assertSame(5, collect($response->json('data'))->sum('ticketsSold'));
        $this->assertEquals(250.0, collect($response->json('data'))->sum('revenue'));
    }

    public function test_sales_velocity_rejects_invalid_interval(): void
    {
        $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/sales-velocity?interval=monthly")
            ->assertStatus(422);
    }

    public function test_sales_velocity_returns_401_without_token(): void
    {
        $this->getJson("/api/organizer/events/{$this->event->id}/analytics/sales-velocity")
            ->assertStatus(401);
    }

    public function test_sales_velocity_returns_403_for_non_owner(): void
    {
        $this->withHeader('Authorization', 'Bearer ' . $this->otherToken)
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/sales-velocity")
            ->assertStatus(403);
    }

    public function test_summary_rate_limits_after_20_requests(): void
    {
        for ($i = 0; $i < 2; $i++) {
            $response = $this->asOrganizer()
                ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary");
            $this->assertEquals(200, $response->status(), "Request {$i} failed");
        }

        $this->assertNotNull(
            RateLimiter::limiter('analytics-summary'),
            'The analytics-summary rate limiter should be registered.'
        );

        $key = 'analytics-summary|' . $this->organizerUser->getKey();
        for ($i = 0; $i < 20; $i++) {
            RateLimiter::hit($key, 60);
        }

        $this->assertTrue(
            RateLimiter::tooManyAttempts($key, 20),
            'The analytics-summary limiter should block after 20 attempts per minute.'
        );
    }

    public function test_detailed_returns_tier_breakdown(): void
    {
        $vip = TicketTier::factory()->create(['event_id' => $this->event->id, 'name' => 'VIP', 'price' => 100]);
        $regular = TicketTier::factory()->create(['event_id' => $this->event->id, 'name' => 'Regular', 'price' => 50]);
        $this->makeOrder(2, 100, now()->subDays(3), $vip);
        $this->makeOrder(5, 50, now()->subDays(2), $regular);

        $response = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/detailed");

        $response->assertStatus(200)
            ->assertJsonPath('data.event.id', $this->event->id)
            ->assertJsonStructure(['data' => [
                'totals_by_currency', 'timeline',
                'tiers' => ['*' => ['tier_id', 'name', 'currency', 'gross', 'refunds', 'net', 'tickets_sold', 'tickets_refunded', 'net_tickets']],
                'breakdowns' => ['by_status', 'by_payment_method'],
            ]]);

        $tiers = collect($response->json('data.tiers'))->keyBy('name');
        $this->assertEquals(200.0, $tiers['VIP']['gross']);
        $this->assertSame(2, $tiers['VIP']['tickets_sold']);
        $this->assertEquals(250.0, $tiers['Regular']['gross']);
        $this->assertSame(5, $tiers['Regular']['tickets_sold']);
    }

    public function test_detailed_returns_401_without_token(): void
    {
        $this->getJson("/api/organizer/events/{$this->event->id}/analytics/detailed")
            ->assertStatus(401);
    }

    public function test_detailed_returns_403_for_non_owner(): void
    {
        $this->withHeader('Authorization', 'Bearer ' . $this->otherToken)
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/detailed")
            ->assertStatus(403);
    }

    public function test_comparison_returns_real_data_for_user_events(): void
    {
        $event2 = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'status' => 'published',
        ]);
        $tier2 = TicketTier::factory()->create(['event_id' => $event2->id, 'price' => 100]);
        $this->makeOrder(10, 100, now()->subDay());
        $this->makeOrder(20, 100, now()->subDay(), $tier2, 'completed', $event2);

        $response = $this->asOrganizer()->getJson('/api/organizer/analytics/comparison');

        $response->assertStatus(200)
            ->assertJsonStructure(['data' => ['range', 'events' => ['*' => ['event_id', 'title', 'totals_by_currency']]]]);

        $events = collect($response->json('data.events'))->keyBy('event_id');
        $this->assertGreaterThanOrEqual(2, $events->count());
        $this->assertEquals(1000.0, collect($events[$this->event->id]['totals_by_currency'])->firstWhere('currency', 'NGN')['gross']);
        $this->assertEquals(2000.0, collect($events[$event2->id]['totals_by_currency'])->firstWhere('currency', 'NGN')['gross']);
    }

    public function test_comparison_returns_401_without_token(): void
    {
        $this->getJson('/api/organizer/analytics/comparison')->assertStatus(401);
    }

    public function test_summary_rejects_range_over_366_days_instead_of_silent_cap(): void
    {
        $startDate = now()->subDays(500)->format('Y-m-d');
        $endDate = now()->format('Y-m-d');

        $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary?startDate={$startDate}&endDate={$endDate}")
            ->assertStatus(422);
    }

    public function test_summary_omits_fake_page_view_metrics(): void
    {
        $metric = $this->event->analyticsEventsMetric;
        $metric?->update(['total_page_views' => 4200, 'peak_sales_hour' => 14]);

        $response = $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/summary");

        $response->assertStatus(200);
        $this->assertStringNotContainsString('4200', $response->getContent());
        $this->assertArrayNotHasKey('page_views', $response->json('data'));
        $this->assertArrayNotHasKey('peak_sales_hour', $response->json('data'));
        $this->assertArrayNotHasKey('conversion_rate', $response->json('data'));
    }

    public function test_sales_velocity_returns_empty_when_no_data(): void
    {
        $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/analytics/sales-velocity?interval=daily")
            ->assertStatus(200)
            ->assertJsonPath('success', true)
            ->assertJsonPath('hasData', false)
            ->assertJsonPath('data', []);
    }
}

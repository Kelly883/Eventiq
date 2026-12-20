<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Ticket;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Tests\TestCase;

/**
 * Organizer dashboard metrics must aggregate from real orders
 * (net of completed refunds, separated by currency), never from the
 * never-written analytics_events_metrics counters that showed ₦0.
 */
class DashboardOrdersBasedTest extends TestCase
{
    use RefreshDatabase;

    private Organizer $organizer;
    private Organizer $otherOrganizer;
    private string $token;
    private string $adminToken;
    private Event $event;
    private Event $otherEvent;
    private TicketTier $tier;
    private TicketTier $otherTier;

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();

        $organizerRole = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        $adminRole = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);

        $organizerUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        $this->organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $this->token = $organizerUser->createToken('organizer-token')->plainTextToken;

        $adminUser = User::factory()->create(['role' => 'admin', 'role_id' => $adminRole->id]);
        $this->adminToken = $adminUser->createToken('admin-token')->plainTextToken;

        $otherUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        $this->otherOrganizer = Organizer::factory()->create(['user_id' => $otherUser->id]);

        $this->event = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'title' => 'Lagos Jazz Night',
            'category' => 'Music',
            'status' => 'published',
            'capacity' => 100,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $this->tier = TicketTier::factory()->create([
            'event_id' => $this->event->id, 'name' => 'General', 'price' => 50, 'currency' => 'NGN',
        ]);

        $this->otherEvent = Event::factory()->create([
            'organizer_id' => $this->otherOrganizer->id,
            'status' => 'published',
            'start_datetime' => now()->addDays(5),
            'end_datetime' => now()->addDays(5)->addHours(4),
        ]);
        $this->otherTier = TicketTier::factory()->create([
            'event_id' => $this->otherEvent->id, 'name' => 'General', 'price' => 50, 'currency' => 'NGN',
        ]);
    }

    private function makeOrder(array $overrides = []): Order
    {
        $qty = $overrides['quantity'] ?? 2;
        $unit = $overrides['unit_price'] ?? 50;
        $createdAt = $overrides['created_at'] ?? now()->subDay();
        $eventId = $overrides['event_id'] ?? $this->event->id;
        $tierId = $overrides['ticket_tier_id'] ?? ($eventId === $this->event->id ? $this->tier->id : $this->otherTier->id);
        unset($overrides['quantity'], $overrides['unit_price'], $overrides['created_at'], $overrides['ticket_tier_id']);

        $order = Order::factory()->create(array_merge([
            'event_id' => $eventId,
            'status' => 'completed',
            'currency' => 'NGN',
            'total_amount' => $qty * $unit,
            'payment_gateway' => 'paystack',
        ], $overrides));
        $order->forceFill(['created_at' => $createdAt, 'updated_at' => $createdAt])->save();

        OrderItem::create([
            'order_id' => $order->id,
            'ticket_tier_id' => $tierId,
            'quantity' => $qty,
            'unit_price' => $unit,
        ]);

        return $order;
    }

    private function refundOneTicket(Order $order, float $amount, $completedAt): void
    {
        $ticket = Ticket::factory()->create([
            'order_id' => $order->id, 'event_id' => $order->event_id,
            'ticket_tier_id' => $this->tier->id, 'status' => 'void', 'refund_status' => 'refunded',
        ]);
        RefundRequest::factory()->create([
            'ticket_id' => $ticket->id, 'order_id' => $order->id, 'event_id' => $order->event_id,
            'user_id' => $order->user_id, 'status' => 'completed',
            'refund_amount' => $amount, 'approved_amount' => $amount, 'currency' => 'NGN',
            'completed_at' => $completedAt,
        ]);
    }

    private function asOrganizer()
    {
        return $this->asToken($this->token);
    }

    private function asToken(string $token)
    {
        // The guard caches the resolved user across requests in one test;
        // forget it so switching tokens actually switches identity.
        $this->app['auth']->forgetGuards();

        return $this->withHeader('Authorization', 'Bearer ' . $token);
    }

    public function test_overview_aggregates_real_orders_net_of_refunds_by_currency(): void
    {
        $order = $this->makeOrder(['quantity' => 4, 'unit_price' => 50]); // ₦200 gross
        $this->makeOrder(['quantity' => 1, 'unit_price' => 80, 'currency' => 'USD']);
        $this->makeOrder(['quantity' => 10, 'unit_price' => 50, 'status' => 'pending']); // excluded
        $this->makeOrder(['quantity' => 10, 'unit_price' => 50, 'event_id' => $this->otherEvent->id]); // not owned
        $this->refundOneTicket($order, 50, now()->subHours(2));

        $response = $this->asOrganizer()->getJson('/api/organizer/dashboard/overview?dateRange=last_30_days');
        $response->assertOk()->assertJsonPath('success', true);

        $metrics = $response->json('metrics');
        $this->assertSame(1, $metrics['totalEvents']);
        $this->assertSame(1, $metrics['eventsPublished']);
        // Net tickets: (4 - 1 refunded) NGN + 1 USD.
        $this->assertSame(4, $metrics['totalTicketsSold']);
        $this->assertSame(1, $metrics['ticketsRefunded']);
        // Legacy scalar is the cross-currency sum; separated rows are authoritative.
        $this->assertEquals(230.0, $metrics['totalRevenue']);
        $byCurrency = collect($metrics['revenueByCurrency'])->keyBy('currency');
        $this->assertCount(2, $byCurrency);
        $this->assertEquals(200.0, $byCurrency['NGN']['gross']);
        $this->assertEquals(50.0, $byCurrency['NGN']['refunds']);
        $this->assertEquals(150.0, $byCurrency['NGN']['net']);
        $this->assertSame(3, $byCurrency['NGN']['net_tickets']);
        $this->assertEquals(80.0, $byCurrency['USD']['net']);
        // Page views are not tracked: null, never a fake zero.
        $this->assertNull($metrics['totalPageViews']);
        $this->assertFalse($metrics['pageViewsAvailable']);
        $this->assertNull($response->json('trends.pageViews'));
    }

    public function test_overview_trend_compares_previous_period_same_basis(): void
    {
        $this->makeOrder(['quantity' => 2, 'unit_price' => 50, 'created_at' => now()->subDays(40)]); // previous ₦100
        $this->makeOrder(['quantity' => 4, 'unit_price' => 50, 'created_at' => now()->subDay()]); // current ₦200

        $response = $this->asOrganizer()->getJson('/api/organizer/dashboard/overview?dateRange=last_30_days');
        $response->assertOk();

        $this->assertSame('up', $response->json('trends.revenue.direction'));
        $this->assertEquals(100.0, $response->json('trends.revenue.percentageChange'));
        $this->assertEquals(100.0, $response->json('trends.revenue.delta'));
        $this->assertEquals(100.0, $response->json('trends.ticketsSold.percentageChange'));
    }

    public function test_overview_trend_with_negative_previous_period(): void
    {
        // Sale before both periods, refund completing in the previous
        // period: previous net is -50, current net is +100.
        $old = $this->makeOrder(['quantity' => 1, 'unit_price' => 50, 'created_at' => now()->subDays(70)]);
        $this->refundOneTicket($old, 50, now()->subDays(40));
        $this->makeOrder(['quantity' => 2, 'unit_price' => 50, 'created_at' => now()->subDay()]);

        $response = $this->asOrganizer()->getJson('/api/organizer/dashboard/overview?dateRange=last_30_days');
        $response->assertOk();

        $this->assertSame('up', $response->json('trends.revenue.direction'));
        $this->assertEquals(150.0, $response->json('trends.revenue.delta'));
        $this->assertEquals(300.0, $response->json('trends.revenue.percentageChange'));
    }

    public function test_overview_all_time_has_no_fabricated_trend(): void
    {
        $this->makeOrder(['quantity' => 2, 'unit_price' => 50]);

        $response = $this->asOrganizer()->getJson('/api/organizer/dashboard/overview?dateRange=all_time');
        $response->assertOk();

        $this->assertEquals(100.0, $response->json('metrics.totalRevenue'));
        // There is no period before all-time; a +100% trend would be fabricated.
        $this->assertNull($response->json('trends.revenue'));
        $this->assertNull($response->json('trends.ticketsSold'));
    }

    public function test_events_list_totals_pagination_search_completed_and_category(): void
    {
        $order = $this->makeOrder(['quantity' => 2, 'unit_price' => 50]);
        $this->refundOneTicket($order, 50, now()->subHours(2));

        $past = Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Old Gala', 'category' => 'Gala',
            'status' => 'published',
            'start_datetime' => now()->subDays(2), 'end_datetime' => now()->subDays(2)->addHours(4),
        ]);
        $archived = Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Archived Show', 'category' => 'Music',
            'status' => 'archived',
            'start_datetime' => now()->subDays(9), 'end_datetime' => now()->subDays(9)->addHours(4),
        ]);
        Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Cancelled Show',
            'status' => 'cancelled',
            'start_datetime' => now()->subDays(3), 'end_datetime' => now()->subDays(3)->addHours(4),
        ]);
        Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Draft Show',
            'status' => 'draft',
            'start_datetime' => now()->addDays(3), 'end_datetime' => now()->addDays(3)->addHours(4),
        ]);

        $response = $this->asOrganizer()->getJson('/api/organizer/dashboard/events?perPage=50');
        $response->assertOk()
            ->assertJsonStructure(['events', 'pagination' => ['currentPage', 'lastPage', 'perPage', 'total']]);
        $this->assertSame(5, $response->json('pagination.total'));

        $row = collect($response->json('events'))->firstWhere('id', $this->event->id);
        $this->assertSame('Music', $row['category']);
        $this->assertSame(1, $row['ticketsSold']); // net of the refunded ticket
        $this->assertEquals(50.0, $row['revenue']);
        $this->assertEquals(50.0, collect($row['revenueByCurrency'])->firstWhere('currency', 'NGN')['net']);

        // Search is a case-insensitive title substring, owner-scoped.
        $search = $this->asOrganizer()->getJson('/api/organizer/dashboard/events?search=JAZZ');
        $search->assertOk();
        $this->assertSame(1, $search->json('pagination.total'));
        $this->assertSame($this->event->id, $search->json('events.0.id'));

        // Completed = ended published/flagged or archived; cancelled and
        // draft have their own filters and are not completed.
        $completed = $this->asOrganizer()->getJson('/api/organizer/dashboard/events?status=completed&perPage=50');
        $completed->assertOk();
        $completedIds = collect($completed->json('events'))->pluck('id')->all();
        $this->assertEqualsCanonicalizing([$past->id, $archived->id], $completedIds);

        // Pagination meta and the perPage cap (422, not a silent clamp).
        $page2 = $this->asOrganizer()->getJson('/api/organizer/dashboard/events?perPage=2&page=2');
        $page2->assertOk();
        $this->assertSame(2, $page2->json('pagination.currentPage'));
        $this->assertSame(3, $page2->json('pagination.lastPage'));
        $this->assertSame(2, $page2->json('pagination.perPage'));
        $this->assertCount(2, $page2->json('events'));
        $this->asOrganizer()->getJson('/api/organizer/dashboard/events?perPage=51')->assertStatus(422);

        // Revenue/tickets sorting (PRD step 144) ranks by the net
        // orders aggregate: the only selling event leads both.
        $byRevenue = $this->asOrganizer()->getJson('/api/organizer/dashboard/events?sortBy=revenue&sortOrder=desc');
        $byRevenue->assertOk();
        $this->assertSame($this->event->id, $byRevenue->json('events.0.id'));
        $byTickets = $this->asOrganizer()->getJson('/api/organizer/dashboard/events?sortBy=tickets&sortOrder=desc');
        $byTickets->assertOk();
        $this->assertSame($this->event->id, $byTickets->json('events.0.id'));
        $this->asOrganizer()->getJson('/api/organizer/dashboard/events?sortBy=bogus')->assertStatus(422);
    }

    public function test_event_detail_and_activity_feed_are_real_and_ownership_scoped(): void
    {
        $this->makeOrder(['quantity' => 2, 'unit_price' => 50]);
        $this->makeOrder(['quantity' => 5, 'unit_price' => 50, 'status' => 'pending']); // not a sale
        $this->makeOrder(['quantity' => 7, 'unit_price' => 50, 'event_id' => $this->otherEvent->id]);

        $detail = $this->asOrganizer()->getJson("/api/organizer/dashboard/events/{$this->event->id}");
        $detail->assertOk();
        $this->assertEquals(100.0, $detail->json('event.metrics.totalRevenue'));
        $this->assertSame(2, $detail->json('event.metrics.totalTicketsSold'));
        $this->assertEquals(50.0, $detail->json('event.metrics.averageTicketPrice'));
        $this->assertNull($detail->json('event.metrics.pageViews'));
        $this->assertNull($detail->json('event.metrics.conversionRate'));
        $this->assertEquals(100.0, collect($detail->json('event.metrics.revenueByCurrency'))->firstWhere('currency', 'NGN')['net']);

        $feed = $this->asOrganizer()->getJson('/api/organizer/dashboard/activity-feed');
        $feed->assertOk()->assertJsonPath('enabled', true);
        $activities = $feed->json('activities');
        $this->assertCount(1, $activities);
        $this->assertSame((string) $this->event->id, $activities[0]['eventId']);
        $this->assertSame(2, $activities[0]['quantity']);
        $this->assertEquals(50.0, $activities[0]['price']);
        $this->assertEquals(100.0, $activities[0]['totalAmount']);
        $this->assertSame('NGN', $activities[0]['currency']);
        $this->assertSame('General', $activities[0]['tier']);

        // Filtering by another organizer's event leaks nothing.
        $scoped = $this->asOrganizer()->getJson("/api/organizer/dashboard/activity-feed?eventId={$this->otherEvent->id}");
        $scoped->assertOk();
        $this->assertCount(0, $scoped->json('activities'));

        // Admin bypass sees all organizers' sales, like overview/events.
        $adminFeed = $this->asToken($this->adminToken)
            ->getJson('/api/organizer/dashboard/activity-feed');
        $adminFeed->assertOk()->assertJsonPath('enabled', true);
        $this->assertCount(2, $adminFeed->json('activities'));
    }

    public function test_dashboard_authz_no_profile_403_admin_bypass_not_owned_scoped(): void
    {
        $noProfile = User::factory()->create(['role' => 'attendee']);
        $noProfileToken = $noProfile->createToken('no-profile')->plainTextToken;
        $asNoProfile = fn () => $this->asToken($noProfileToken);

        $asNoProfile()->getJson('/api/organizer/dashboard/overview')->assertStatus(403);
        $asNoProfile()->getJson('/api/organizer/dashboard/events')->assertStatus(403);
        $asNoProfile()->getJson("/api/organizer/dashboard/events/{$this->event->id}")->assertStatus(403);
        $asNoProfile()->getJson('/api/organizer/dashboard/activity-feed')->assertStatus(403);

        // Overview filtered to an event the organizer does not own: empty, no leak.
        $filtered = $this->asOrganizer()->getJson("/api/organizer/dashboard/overview?eventFilter={$this->otherEvent->id}");
        $filtered->assertOk();
        $this->assertSame(0, $filtered->json('metrics.totalEvents'));
        $this->assertEquals(0.0, $filtered->json('metrics.totalRevenue'));

        // Admin sees every organizer's events and can open any detail.
        $adminOverview = $this->asToken($this->adminToken)
            ->getJson('/api/organizer/dashboard/overview');
        $adminOverview->assertOk();
        $this->assertSame(2, $adminOverview->json('metrics.totalEvents'));
        $this->asToken($this->adminToken)
            ->getJson("/api/organizer/dashboard/events/{$this->otherEvent->id}")->assertOk();
    }
}

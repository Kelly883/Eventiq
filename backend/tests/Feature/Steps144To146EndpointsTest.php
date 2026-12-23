<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Inventory\Models\TicketInventory;
use App\Features\Pricing\Models\PricingWindow;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * PRD steps 144-146 endpoint contracts: dashboard (144), public
 * events (145), calendar (146). Canonical shapes are covered by the
 * older suites; these pin the PRD vocabulary/aliases and the gaps
 * fixed in this pass.
 */
class Steps144To146EndpointsTest extends TestCase
{
    use RefreshDatabase;

    private Organizer $organizer;
    private Organizer $otherOrganizer;
    private string $token;
    private string $attendeeToken;
    private Event $upcoming;
    private Event $past;
    private Event $draft;
    private Event $otherEvent;
    private TicketTier $tier;

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();

        $organizerRole = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        $attendeeRole = Role::firstOrCreate(['name' => 'attendee'], ['description' => 'Attendee', 'isSystemRole' => true]);

        $organizerUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        $this->organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $this->token = $organizerUser->createToken('organizer-token')->plainTextToken;

        $attendee = User::factory()->create(['role' => 'attendee', 'role_id' => $attendeeRole->id]);
        $this->attendeeToken = $attendee->createToken('attendee-token')->plainTextToken;

        $otherUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        $this->otherOrganizer = Organizer::factory()->create(['user_id' => $otherUser->id]);

        $this->upcoming = Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Upcoming Show',
            'status' => 'published', 'is_public' => true, 'category' => 'Music',
            'capacity' => 100,
            'start_datetime' => now()->addDays(10), 'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $this->past = Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Past Show',
            'status' => 'published', 'is_public' => true, 'category' => 'Music',
            'start_datetime' => now()->subDays(10), 'end_datetime' => now()->subDays(10)->addHours(4),
        ]);
        $this->draft = Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Draft Show',
            'status' => 'draft', 'is_public' => false, 'category' => 'Music',
            'start_datetime' => now()->addDays(20), 'end_datetime' => now()->addDays(20)->addHours(4),
        ]);
        $this->otherEvent = Event::factory()->create([
            'organizer_id' => $this->otherOrganizer->id, 'title' => 'Other Show',
            'status' => 'published', 'is_public' => true, 'category' => 'Music',
            'start_datetime' => now()->addDays(5), 'end_datetime' => now()->addDays(5)->addHours(4),
        ]);
        $this->tier = TicketTier::factory()->create([
            'event_id' => $this->upcoming->id, 'name' => 'General', 'price' => 50,
            'currency' => 'NGN', 'quantity' => 100, 'sold_count' => 4,
            'status' => 'published', 'is_active' => true,
        ]);
    }

    private function asToken(string $token)
    {
        $this->app['auth']->forgetGuards();

        return $this->withHeader('Authorization', 'Bearer ' . $token);
    }

    private function makeOrder(Event $event, TicketTier $tier, int $qty, float $unit, array $overrides = []): Order
    {
        $createdAt = $overrides['created_at'] ?? now()->subDay();
        unset($overrides['created_at']);
        $order = Order::factory()->create(array_merge([
            'event_id' => $event->id, 'status' => 'completed', 'currency' => 'NGN',
            'total_amount' => $qty * $unit, 'payment_gateway' => 'paystack',
            'billing_email' => 'buyer@example.com',
        ], $overrides));
        $order->forceFill(['created_at' => $createdAt, 'updated_at' => $createdAt])->save();
        OrderItem::create([
            'order_id' => $order->id, 'ticket_tier_id' => $tier->id,
            'quantity' => $qty, 'unit_price' => $unit,
        ]);

        return $order;
    }

    // ── Step 144: dashboard ──────────────────────────────────────────

    public function test_step144_overview_prd_vocabulary_and_buckets(): void
    {
        $this->makeOrder($this->upcoming, $this->tier, 2, 50);

        // PRD dateRange + eventFilter bucket (previously: 422 / empty).
        $res = $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/overview?dateRange=30days&eventFilter=upcoming')
            ->assertOk();
        $res->assertJsonPath('metrics.totalEventCount', 1)
            ->assertJsonPath('metrics.upcomingEventCount', 1)
            ->assertJsonPath('metrics.totalTicketsSold', 2)
            ->assertJsonPath('metrics.averageConversionRate', null)
            ->assertJsonPath('metrics.conversionRateAvailable', false);
        $this->assertContains($res->json('trends.revenueTrend'), ['up', 'down', 'flat']);
        $this->assertContains($res->json('trends.ticketsTrend'), ['up', 'down', 'flat']);
        $this->assertNull($res->json('trends.conversionTrend'));

        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/overview?dateRange=all&eventFilter=draft')
            ->assertOk()->assertJsonPath('metrics.totalEventCount', 1)
            ->assertJsonPath('trends.revenueTrend', null);
        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/overview?eventFilter=past')
            ->assertOk()->assertJsonPath('metrics.totalEventCount', 1);
        // Single-event id filter still works; garbage is a 422.
        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/overview?eventFilter=' . $this->upcoming->id)
            ->assertOk()->assertJsonPath('metrics.totalEventCount', 1);
        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/overview?eventFilter=bogus')
            ->assertStatus(422);
        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/overview?dateRange=fortnight')
            ->assertStatus(422);
    }

    public function test_step144_events_buckets_sorting_offset_and_fields(): void
    {
        $pastTier = TicketTier::factory()->create([
            'event_id' => $this->past->id, 'name' => 'General', 'price' => 10,
            'currency' => 'NGN', 'quantity' => 50, 'sold_count' => 1,
            'status' => 'published', 'is_active' => true,
        ]);
        $this->makeOrder($this->upcoming, $this->tier, 4, 50);   // revenue 200
        $this->makeOrder($this->past, $pastTier, 1, 10);          // revenue 10

        $res = $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events?status=upcoming')
            ->assertOk()->assertJsonPath('total', 1);
        $row = $res->json('events.0');
        $this->assertSame($this->upcoming->id, $row['id']);
        $this->assertSame(200.0, (float) $row['totalRevenue']);
        $this->assertSame(4, $row['totalTicketsSold']);
        $this->assertSame(96, $row['ticketsAvailable']);
        $this->assertSame(4.0, (float) $row['utilizationPercentage']);
        $this->assertNull($row['conversionRate']);
        $this->assertArrayHasKey('thumbnailUrl', $row);
        $this->assertArrayHasKey('date', $row);

        // Revenue/tickets sorting (previously rejected 422).
        $ids = collect($this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events?sortBy=revenue&sortOrder=asc')
            ->assertOk()->json('events'))->pluck('id')->all();
        $this->assertSame([$this->draft->id, $this->past->id, $this->upcoming->id], $ids);
        $ids = collect($this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events?sortBy=tickets&sortOrder=desc')
            ->assertOk()->json('events'))->pluck('id')->all();
        $this->assertSame($this->upcoming->id, $ids[0]);

        // PRD limit/offset pagination.
        $res = $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events?sortBy=date&sortOrder=asc&limit=1&offset=1')
            ->assertOk()->assertJsonPath('total', 3)
            ->assertJsonPath('pagination.perPage', 1);
        $this->assertCount(1, $res->json('events'));
        $this->assertSame($this->upcoming->id, $res->json('events.0.id'));

        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events?status=past')
            ->assertOk()->assertJsonPath('total', 1)
            ->assertJsonPath('events.0.id', $this->past->id);
        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events?limit=0')->assertStatus(422);
        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events?offset=-1')->assertStatus(422);
    }

    public function test_step144_detail_activity_and_preferences_prd_shapes(): void
    {
        PricingWindow::factory()->create([
            'event_id' => $this->upcoming->id, 'window_name' => 'Early',
            'start_date_time' => now()->subDay(), 'end_date_time' => now()->addDay(),
            'price' => 40, 'is_active' => true,
        ]);
        PricingWindow::factory()->create([
            'event_id' => $this->upcoming->id, 'window_name' => 'Later',
            'start_date_time' => now()->addDays(2), 'end_date_time' => now()->addDays(3),
            'price' => 60, 'is_active' => true,
        ]);
        $this->makeOrder($this->upcoming, $this->tier, 2, 50, ['created_at' => now()->subHours(2)]);
        $this->makeOrder($this->upcoming, $this->tier, 1, 50, ['created_at' => now()->subHour()]);

        $res = $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events/' . $this->upcoming->id)->assertOk();
        $this->assertSame(96, $res->json('tiers.0.ticketsAvailable'));
        $this->assertSame(4.0, (float) $res->json('tiers.0.salesProgressPercentage'));
        $windows = collect($res->json('pricingWindows'));
        $this->assertTrue($windows->firstWhere('windowName', 'Early')['isActive']);
        $this->assertGreaterThan(0, $windows->firstWhere('windowName', 'Early')['countdownSeconds']);
        $this->assertFalse($windows->firstWhere('windowName', 'Later')['isActive']);
        $this->assertGreaterThan(0, $windows->firstWhere('windowName', 'Later')['countdownSeconds']);

        // Activity: PRD filter names, offset, buyerEmail, aliases.
        $res = $this->asToken($this->token)->getJson(
            '/api/organizer/dashboard/activity-feed?eventFilter=' . $this->upcoming->id
            . '&tierFilter=' . $this->tier->id . '&limit=1&offset=1'
        )->assertOk();
        $this->assertCount(1, $res->json('activities'));
        $activity = $res->json('activities.0');
        $this->assertSame(2, $activity['quantity']); // older sale after offset
        $this->assertSame('buyer@example.com', $activity['buyerEmail']);
        $this->assertSame('General', $activity['tierName']);
        $this->assertSame(50.0, (float) $activity['unitPrice']);
        $this->assertNotEmpty($activity['saleTimestamp']);

        // Preferences: PRD camelCase + range vocabulary.
        $this->asToken($this->token)->patchJson('/api/organizer/dashboard/preferences', [
            'defaultEventFilter' => 'upcoming', 'defaultDateRange' => '7days',
            'expandedEventId' => $this->upcoming->id,
            'showActivityFeed' => true, 'autoRefreshEnabled' => true,
        ])->assertOk()
            ->assertJsonPath('preferences.defaultEventFilter', 'upcoming')
            ->assertJsonPath('preferences.defaultDateRange', 'last_7_days')
            ->assertJsonPath('preferences.expandedEventId', $this->upcoming->id)
            ->assertJsonPath('preferences.autoRefreshEnabled', true);
        $this->asToken($this->token)->patchJson('/api/organizer/dashboard/preferences', [
            'expandedEventId' => null,
        ])->assertOk()->assertJsonPath('preferences.expandedEventId', null);
        $this->asToken($this->token)->patchJson('/api/organizer/dashboard/preferences', [
            'defaultDateRange' => 'fortnight',
        ])->assertStatus(422);
    }

    public function test_step144_auth_ownership_and_rate_limits(): void
    {
        foreach ([
            '/api/organizer/dashboard/overview',
            '/api/organizer/dashboard/events',
            '/api/organizer/dashboard/events/' . $this->upcoming->id,
            '/api/organizer/dashboard/activity-feed',
            '/api/organizer/dashboard/preferences',
        ] as $url) {
            $this->defaultHeaders = [];
            $this->app['auth']->forgetGuards();
            $this->getJson($url)->assertStatus(401);
            $this->asToken($this->attendeeToken)->getJson($url)->assertStatus(403);
        }
        $this->defaultHeaders = [];
        $this->app['auth']->forgetGuards();
        $this->patchJson('/api/organizer/dashboard/preferences', [])->assertStatus(401);
        $this->asToken($this->attendeeToken)
            ->patchJson('/api/organizer/dashboard/preferences', [])->assertStatus(403);

        // Other organizer's event detail is a 404, never leaked.
        $this->asToken($this->token)
            ->getJson('/api/organizer/dashboard/events/' . $this->otherEvent->id)
            ->assertStatus(404);

        // Route throttle wiring: per-endpoint 20/min GET buckets,
        // 10/min preferences PATCH bucket.
        $middleware = collect(Route::getRoutes())->mapWithKeys(fn ($r) => [
            implode('|', $r->methods()) . ' ' . $r->uri() => $r->gatherMiddleware(),
        ]);
        $this->assertContains('throttle:dashboard-organizer-overview', $middleware['GET|HEAD api/organizer/dashboard/overview']);
        $this->assertContains('throttle:dashboard-events', $middleware['GET|HEAD api/organizer/dashboard/events']);
        $this->assertContains('throttle:dashboard-event-detail', $middleware['GET|HEAD api/organizer/dashboard/events/{eventId}']);
        $this->assertContains('throttle:dashboard-activity', $middleware['GET|HEAD api/organizer/dashboard/activity-feed']);
        $this->assertContains('throttle:dashboard-preferences', $middleware['GET|HEAD api/organizer/dashboard/preferences']);
        $patch = collect($middleware)->first(fn ($m, $k) => str_contains($k, 'PATCH') && str_ends_with($k, 'api/organizer/dashboard/preferences'));
        $this->assertContains('throttle:dashboard-preferences-update', $patch);

        // PATCH limit actually bites at 10/min.
        Cache::flush();
        for ($i = 0; $i < 10; $i++) {
            $this->asToken($this->token)
                ->patchJson('/api/organizer/dashboard/preferences', ['show_activity_feed' => true])
                ->assertOk();
        }
        $this->asToken($this->token)
            ->patchJson('/api/organizer/dashboard/preferences', ['show_activity_feed' => true])
            ->assertStatus(429);
    }

    // ── Step 145: public events ──────────────────────────────────────

    public function test_step145_prd_paths_and_param_vocabulary(): void
    {
        $cheap = Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Jazz Cheap Night',
            'status' => 'published', 'is_public' => true, 'category' => 'Music',
            'start_datetime' => now()->addDays(3), 'end_datetime' => now()->addDays(3)->addHours(3),
        ]);
        TicketTier::factory()->create([
            'event_id' => $cheap->id, 'name' => 'General', 'price' => 20, 'currency' => 'NGN',
            'quantity' => 50, 'sold_count' => 40, 'status' => 'published', 'is_active' => true,
        ]);

        // PRD list path + limit/dateRange/price/sort vocabulary.
        $res = $this->getJson('/api/events/public/list?limit=1&dateRange=this-month&priceMin=10&priceMax=30&sortBy=price&sortOrder=asc')
            ->assertOk();
        $this->assertCount(1, $res->json('data'));
        $this->assertSame($cheap->id, $res->json('data.0.id'));
        $this->assertSame(1, $res->json('meta.per_page'));
        $this->assertGreaterThanOrEqual(1, $res->json('meta.total'));

        $ids = collect($this->getJson('/api/events/public/list?sortBy=popularity&sortOrder=desc')
            ->assertOk()->json('data'))->pluck('id')->all();
        $this->assertSame($cheap->id, $ids[0]); // 40 sold beats 4
        $this->getJson('/api/events/public/list?priceMin=50&priceMax=10')->assertStatus(422);
        $this->getJson('/api/events/public/list?dateRange=custom')->assertStatus(422);
        $this->getJson('/api/events/public/list?dateRange=custom&startDate=' . now()->addDays(9)->toDateString() . '&endDate=' . now()->addDays(1)->toDateString())
            ->assertStatus(422);
        $this->getJson('/api/events/public/list?sortBy=bogus')->assertStatus(422);

        // Draft/private/past never listed.
        $ids = collect($this->getJson('/api/events/public/list?limit=50')->assertOk()->json('data'))
            ->pluck('id')->all();
        $this->assertNotContains($this->draft->id, $ids);
        $this->assertNotContains($this->past->id, $ids);

        // Search: organizer name + date, length bounds.
        $res = $this->getJson('/api/events/public/search?q=jazz')->assertOk();
        $hit = collect($res->json('data'))->firstWhere('id', $cheap->id);
        $this->assertNotNull($hit);
        $this->assertSame($this->organizer->displayName, $hit['organizer_name']);
        $this->assertNotEmpty($hit['date']);
        $this->getJson('/api/events/public/search?q=j')->assertStatus(400);
        $this->getJson('/api/events/public/search?q=' . str_repeat('a', 101))->assertStatus(400);

        // Filters carry date-range options.
        $res = $this->getJson('/api/events/public/filters')->assertOk();
        $this->assertContains('this-week', collect($res->json('data.date_ranges'))->pluck('value')->all());
        $this->assertNotEmpty($res->json('data.categories'));
        $this->assertArrayHasKey('price_range', $res->json('data'));

        // Detail via PRD path; draft is 404; organizer detail fields.
        $res = $this->getJson('/api/events/public/' . $this->upcoming->id)->assertOk();
        $this->assertArrayHasKey('bio', $res->json('data.organizer'));
        $this->assertArrayHasKey('brandingColors', $res->json('data.organizer'));
        $this->assertArrayHasKey('socialLinks', $res->json('data.organizer'));
        $this->assertArrayNotHasKey('email', $res->json('data.organizer'));
        $this->getJson('/api/events/public/' . $this->draft->id)->assertStatus(404);
        $this->getJson('/api/events/public/999999')->assertStatus(404);

        // Category: sort + category info + total.
        $res = $this->getJson('/api/events/public/category/music?sortBy=popularity&limit=2')->assertOk();
        $this->assertSame('music', $res->json('category.slug'));
        $this->assertSame($cheap->id, $res->json('data.0.id'));
        $this->assertGreaterThanOrEqual(2, $res->json('meta.total'));
        $this->getJson('/api/events/public/category/nonexistent-xyz')->assertStatus(404);
    }

    public function test_step145_pricing_countdown_fallback_and_hidden_tier_leak(): void
    {
        $hiddenTier = TicketTier::factory()->create([
            'event_id' => $this->upcoming->id, 'name' => 'Secret', 'price' => 999,
            'currency' => 'NGN', 'quantity' => 10, 'sold_count' => 0,
            'status' => 'published', 'is_active' => true, 'is_visible' => false,
        ]);
        $hiddenWindow = PricingWindow::factory()->create([
            'event_id' => $this->upcoming->id, 'ticket_category_id' => $hiddenTier->id,
            'window_name' => 'SecretWindow',
            'start_date_time' => now()->subDay(), 'end_date_time' => now()->addDay(),
            'price' => 777, 'is_active' => true,
        ]);
        PricingWindow::factory()->create([
            'event_id' => $this->upcoming->id, 'ticket_category_id' => $this->tier->id,
            'window_name' => 'EarlyBird',
            'start_date_time' => now()->subDay(), 'end_date_time' => now()->addHours(5),
            'price' => 40, 'is_active' => true,
        ]);
        PricingWindow::factory()->create([
            'event_id' => $this->upcoming->id, 'ticket_category_id' => $this->tier->id,
            'window_name' => 'RegularLater',
            'start_date_time' => now()->addHours(6), 'end_date_time' => now()->addDays(2),
            'price' => 60, 'is_active' => true,
        ]);

        $res = $this->getJson('/api/events/public/' . $this->upcoming->id . '/pricing')->assertOk();
        $this->assertSame('EarlyBird', $res->json('data.current_pricing.window_name'));
        $this->assertSame('RegularLater', $res->json('data.next_pricing.window_name'));
        $this->assertGreaterThan(0, $res->json('data.countdown_seconds'));
        $this->assertNotEmpty($res->json('data.next_price_change_at'));
        $this->assertNull($res->json('data.fallback_pricing'));
        $tier = collect($res->json('data.ticket_tiers'))->firstWhere('id', $this->tier->id);
        $this->assertArrayHasKey('current_price', $tier);
        $this->assertSame(60.0, (float) $tier['next_price_change']['price']);
        // Hidden tier and its window never surface. Check structured values,
        // not raw substrings: '777' legitimately appears inside countdown
        // floats and UUIDs, which false-positived in CI #777.
        $this->assertStringNotContainsString('Secret', $res->getContent());
        // Key-aware: ids only compared in id fields and prices only in price
        // fields, so unrelated numbers (countdowns, quantities) cannot collide.
        $collectByKey = function ($value, array $keys) use (&$collectByKey): array {
            if (! is_array($value)) {
                return [];
            }
            $found = [];
            foreach ($value as $key => $item) {
                if (in_array($key, $keys, true) && ! is_array($item)) {
                    $found[] = $item;
                }
                $found = array_merge($found, $collectByKey($item, $keys));
            }

            return $found;
        };
        $assertNoHiddenLeak = function (array $payload) use ($collectByKey, $hiddenTier, $hiddenWindow): void {
            $ids = $collectByKey($payload, ['id', 'window_id', 'ticket_category_id', 'ticket_tier_id', 'tier_id']);
            $this->assertNotContains($hiddenTier->id, $ids, 'Hidden tier id leaked');
            $this->assertNotContains($hiddenWindow->id, $ids, 'Hidden window id leaked');
            foreach ($collectByKey($payload, ['price', 'effective_price', 'current_price']) as $price) {
                $this->assertNotSame(777.0, (float) $price, 'Hidden window price leaked');
                $this->assertNotSame(999.0, (float) $price, 'Hidden tier price leaked');
            }
        };
        $assertNoHiddenLeak($res->json());
        $this->assertNull(collect($res->json('data.ticket_tiers'))->firstWhere('id', $hiddenTier->id));
        $windows = $this->getJson('/api/public/events/' . $this->upcoming->id . '/pricing-windows')->assertOk();
        $this->assertStringNotContainsString('SecretWindow', $windows->getContent());
        $assertNoHiddenLeak($windows->json());

        // No live window: most recent is fallback, not current.
        $stale = Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'title' => 'Stale Pricing Show',
            'status' => 'published', 'is_public' => true, 'category' => 'Music',
            'start_datetime' => now()->addDays(4), 'end_datetime' => now()->addDays(4)->addHours(3),
        ]);
        PricingWindow::factory()->create([
            'event_id' => $stale->id, 'window_name' => 'ExpiredDeal',
            'start_date_time' => now()->subDays(5), 'end_date_time' => now()->subDays(4),
            'price' => 30, 'is_active' => true,
        ]);
        $res = $this->getJson('/api/events/public/' . $stale->id . '/pricing')->assertOk();
        $this->assertNull($res->json('data.current_pricing'));
        $this->assertSame('ExpiredDeal', $res->json('data.fallback_pricing.window_name'));
        $this->assertTrue($res->json('data.fallback_pricing.is_fallback'));

        // Related via PRD path excludes self/draft/past, organizer minimized shape.
        $res = $this->getJson('/api/events/public/' . $this->upcoming->id . '/related')->assertOk();
        $ids = collect($res->json('data'))->pluck('id')->all();
        $this->assertNotContains($this->upcoming->id, $ids);
        $this->assertNotContains($this->draft->id, $ids);
        $this->assertNotContains($this->past->id, $ids);
        $this->getJson('/api/events/public/' . $this->draft->id . '/related')->assertStatus(404);
        $this->getJson('/api/events/public/' . $this->draft->id . '/pricing')->assertStatus(404);
    }

    public function test_step145_private_organizer_minimized_everywhere(): void
    {
        $this->organizer->forceFill(['isPublic' => false])->save();

        $res = $this->getJson('/api/events/public/' . $this->upcoming->id)->assertOk();
        $this->assertNull($res->json('data.organizer.name'));
        $this->assertNull($res->json('data.organizer.bio'));
        $this->assertNull($res->json('data.organizer.socialLinks'));
        $this->assertNull($res->json('data.organizer.brandingColors'));

        $res = $this->getJson('/api/events/public/search?q=upcoming')->assertOk();
        $hit = collect($res->json('data'))->firstWhere('id', $this->upcoming->id);
        $this->assertNotNull($hit);
        $this->assertNull($hit['organizer_name']);
        $this->assertNull($hit['organizer']);
    }

    // ── Step 146: calendar ───────────────────────────────────────────

    public function test_step146_month_week_and_prd_param_vocabulary(): void
    {
        $month = $this->upcoming->start_datetime->format('Y-m');
        $res = $this->getJson('/api/events/public/calendar?month=' . $month)->assertOk();
        $this->assertSame($month, $res->json('data.month'));
        $ids = collect($res->json('data.events.data'))->pluck('id')->all();
        $this->assertContains($this->upcoming->id, $ids);
        $this->assertNotContains($this->draft->id, $ids);
        // (A past published event legitimately appears in its month.)

        // A different month must not return this month's events
        // (previously ?month= was ignored entirely).
        $otherMonth = $this->upcoming->start_datetime->copy()->addMonths(3)->format('Y-m');
        $res = $this->getJson('/api/events/public/calendar?month=' . $otherMonth)->assertOk();
        $this->assertNotContains($this->upcoming->id,
            collect($res->json('data.events.data'))->pluck('id')->all());

        $week = $this->upcoming->start_datetime->format('o-\WW');
        $res = $this->getJson('/api/events/public/calendar?week=' . $week)->assertOk();
        $this->assertSame($week, $res->json('data.week'));
        $this->assertContains($this->upcoming->id,
            collect($res->json('data.events.data'))->pluck('id')->all());

        $this->getJson('/api/events/public/calendar?month=2026-13')->assertStatus(422);
        $this->getJson('/api/events/public/calendar?month=bogus')->assertStatus(422);
        $this->getJson('/api/events/public/calendar?week=2021-W53')->assertStatus(422);
        $this->getJson('/api/events/public/calendar?week=2026-W99')->assertStatus(422);
        $this->getJson('/api/events/public/calendar?priceMin=100&priceMax=10')->assertStatus(422);
        $this->getJson('/api/events/public/calendar?sortBy=bogus')->assertStatus(422);

        // priceMin/priceMax + category + location aliases filter.
        $res = $this->getJson('/api/events/public/calendar?month=' . $month
            . '&category=music&priceMin=10&priceMax=100')->assertOk();
        $this->assertContains($this->upcoming->id,
            collect($res->json('data.events.data'))->pluck('id')->all());
        $res = $this->getJson('/api/events/public/calendar?month=' . $month
            . '&priceMin=1000')->assertOk();
        $this->assertNotContains($this->upcoming->id,
            collect($res->json('data.events.data'))->pluck('id')->all());
    }

    public function test_step146_grouped_dates_availability_and_summary_price_filter(): void
    {
        TicketInventory::factory()->create([
            'event_id' => $this->upcoming->id, 'ticket_tier_id' => $this->tier->id,
            'total_allocated' => 100, 'total_sold' => 90, 'low_stock_threshold' => 10,
        ]);
        $expensiveTier = TicketTier::factory()->create([
            'event_id' => $this->otherEvent->id, 'name' => 'General', 'price' => 500,
            'currency' => 'NGN', 'quantity' => 50, 'sold_count' => 0,
            'status' => 'published', 'is_active' => true,
        ]);

        $start = now()->toDateString();
        $end = now()->addDays(30)->toDateString();
        $res = $this->getJson("/api/events/public/calendar/range?startDate={$start}&endDate={$end}")
            ->assertOk();
        $this->assertSame($start, $res->json('data.startDate'));
        $this->assertSame($end, $res->json('data.endDate'));
        $this->assertGreaterThanOrEqual(2, $res->json('data.totalEvents'));

        $day = collect($res->json('data.dates'))
            ->firstWhere('date', $this->upcoming->start_datetime->toDateString());
        $this->assertNotNull($day);
        $this->assertSame(1, $day['eventCount']);
        $this->assertSame('low', $day['availability']); // 10/100 remaining < 20%
        $nested = collect($day['events'])->firstWhere('id', $this->upcoming->id);
        $this->assertNotNull($nested);
        $this->assertSame(10, $nested['ticketsAvailable']);
        $this->assertSame(50.0, (float) $nested['startingPrice']);
        $this->assertArrayHasKey('brandingColors', $nested['organizer']);

        // Summary respects the price filter (previously counted the
        // expensive event the events list had excluded).
        Cache::flush();
        $res = $this->getJson("/api/events/public/calendar/range?start_date={$start}&end_date={$end}&priceMax=100")
            ->assertOk();
        $summaryIds = collect($res->json('data.events.data'))->pluck('id')->all();
        $this->assertContains($this->upcoming->id, $summaryIds);
        $this->assertNotContains($this->otherEvent->id, $summaryIds);
        $this->assertSame(1, collect($res->json('data.summary'))->sum('total_events'));
        $this->assertSame(1, collect($res->json('data.dates'))->sum('eventCount'));
    }

    public function test_step146_day_detail_and_range_validation(): void
    {
        $date = $this->upcoming->start_datetime->toDateString();
        $res = $this->getJson('/api/events/public/calendar/day/' . $date)->assertOk();
        $this->assertSame($date, $res->json('data.date'));
        $this->assertSame(1, $res->json('data.total'));
        $row = collect($res->json('data.events.data'))->firstWhere('id', $this->upcoming->id);
        $this->assertNotNull($row);
        $this->assertArrayHasKey('startTime', $row);
        $this->assertArrayHasKey('bannerUrl', $row);
        $this->assertSame(50.0, (float) $row['startingPrice']);
        $this->assertNotEmpty($row['ticketTiers']);
        $this->assertArrayHasKey('brandingColors', $row['organizer']);

        // Empty day: 200/total 0 (frontend contract), malformed: 400.
        $this->getJson('/api/events/public/calendar/day/2020-01-01')
            ->assertOk()->assertJsonPath('data.total', 0);
        $this->getJson('/api/events/public/calendar/day/2026-02-30')->assertStatus(400);
        $this->getJson('/api/events/public/calendar/day/bogus')->assertStatus(400);
        $this->getJson('/api/events/public/calendar/day/' . $date . '?sortBy=bogus')
            ->assertStatus(422);

        // Range bounds are required; end before start is a 422.
        $this->getJson('/api/events/public/calendar/range')->assertStatus(422);
        $this->getJson('/api/events/public/calendar/range?startDate=2026-03-31&endDate=2026-03-01')
            ->assertStatus(422);
        $this->getJson('/api/events/public/calendar/range?startDate=bogus&endDate=2026-03-01')
            ->assertStatus(422);
        // Equal bounds are a valid single-day range.
        $this->getJson("/api/events/public/calendar/range?startDate={$date}&endDate={$date}")
            ->assertOk()->assertJsonPath('data.totalEvents', 1);
    }
}

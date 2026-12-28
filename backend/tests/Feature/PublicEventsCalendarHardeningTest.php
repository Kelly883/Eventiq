<?php

namespace Tests\Feature;

use App\Features\Pricing\Models\PricingWindow;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\RateLimiter;
use Tests\TestCase;

/**
 * Regression coverage for the public events + calendar contract:
 * published/upcoming defaults, validated params (422 not 500), clamped
 * limit/per_page, case-insensitive category, escaped LIKE search,
 * unpublished/deactivated tier and private-organizer leaks, related
 * events, calendar summary/tz/min-price correctness, and pricing-window
 * N+1 on lists.
 */
class PublicEventsCalendarHardeningTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        // Rate limiting itself is covered by the existing browsing/calendar
        // tests; lift it here so multi-request contract checks don't 429.
        RateLimiter::for('discovery', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
    }


    /**
     * Application queries only: the aborted-connection guard
     * (registered globally and innermost in the api group) probes
     * with SAVEPOINT/RELEASE on Postgres inside the
     * RefreshDatabase transaction — a fixed 4 statements per
     * request regardless of row count (CI #841: 8 + 4 = 12).
     * Excluding the probe keeps the N+1 bound at full strength.
     */
    private function applicationQueryCount(): int
    {
        return count(array_filter(
            DB::getQueryLog(),
            fn (array $q) => ! preg_match(
                '/^(SAVEPOINT|RELEASE SAVEPOINT|SELECT pg_current_xact_id_if_assigned)/i',
                trim($q['query'])
            )
        ));
    }

    private function futureEvent(array $attrs = []): Event
    {
        return Event::factory()->create(array_merge([
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(5),
            'end_datetime' => now()->addDays(5)->addHours(3),
        ], $attrs));
    }

    private function tier(Event $event, array $attrs = []): TicketTier
    {
        return TicketTier::factory()->create(array_merge([
            'event_id' => $event->id,
            'status' => 'published',
            'is_active' => true,
            'price' => 100,
            'early_bird_price' => null,
            'quantity' => 50,
            'sold_count' => 0,
            'currency' => 'NGN',
        ], $attrs));
    }

    // ── GET /api/events ──────────────────────────────────────────────

    public function test_browse_defaults_to_upcoming_and_include_past_opts_in(): void
    {
        $future = $this->futureEvent();
        $past = Event::factory()->create([
            'status' => 'published',
            'start_datetime' => now()->subDays(10),
            'end_datetime' => now()->subDays(10)->addHours(3),
        ]);
        $ongoing = Event::factory()->create([
            'status' => 'published',
            'start_datetime' => now()->subHour(),
            'end_datetime' => now()->addHours(2),
        ]);

        $ids = collect($this->getJson('/api/events')->assertOk()->json('data'))->pluck('id');
        $this->assertTrue($ids->contains($future->id));
        $this->assertTrue($ids->contains($ongoing->id), 'ongoing event should still be browsable');
        $this->assertFalse($ids->contains($past->id));

        $ids = collect($this->getJson('/api/events?include_past=1')->assertOk()->json('data'))->pluck('id');
        $this->assertTrue($ids->contains($past->id));
    }

    public function test_browse_returns_pagination_meta_and_clamps_limit_floor(): void
    {
        $this->futureEvent();
        $this->futureEvent();
        $this->futureEvent();

        $response = $this->getJson('/api/events?limit=0')->assertOk();
        $this->assertCount(1, $response->json('data'), 'limit=0 clamps to floor of 1, not an empty page');
        $response->assertJsonPath('meta.total', 3);
        $response->assertJsonPath('meta.per_page', 1);
        $response->assertJsonPath('meta.current_page', 1);

        $response = $this->getJson('/api/events?per_page=2&page=2')->assertOk();
        $this->assertCount(1, $response->json('data'));
        $response->assertJsonPath('meta.last_page', 2);
    }

    public function test_browse_invalid_params_are_422_not_500(): void
    {
        $this->getJson('/api/events?category[]=music')->assertStatus(422);
        $this->getJson('/api/events?limit=abc')->assertStatus(422);
        $this->getJson('/api/events?search[]=x')->assertStatus(422);
        $this->getJson('/api/events?sort=bogus')->assertStatus(422);
        $this->getJson('/api/events?page=0')->assertStatus(422);
    }

    public function test_browse_category_is_case_insensitive(): void
    {
        $event = $this->futureEvent(['category' => 'Music']);
        $this->futureEvent(['category' => 'sports']);

        foreach (['music', 'MUSIC', 'MuSiC'] as $category) {
            $ids = collect($this->getJson("/api/events?category={$category}")->assertOk()->json('data'))->pluck('id');
            $this->assertSame([$event->id], $ids->all(), "category={$category} should match stored 'Music'");
        }
    }

    public function test_browse_search_escapes_like_wildcards(): void
    {
        $percent = $this->futureEvent(['title' => '100% Live Lagos']);
        $this->futureEvent(['title' => '1000 Live Lagos']);
        $underscore = $this->futureEvent(['title' => 'A_B Party']);
        $this->futureEvent(['title' => 'AXB Party']);

        $ids = collect($this->getJson('/api/events?search=' . urlencode('100%'))->assertOk()->json('data'))->pluck('id');
        $this->assertSame([$percent->id], $ids->all());

        $ids = collect($this->getJson('/api/events?search=' . urlencode('A_B'))->assertOk()->json('data'))->pluck('id');
        $this->assertSame([$underscore->id], $ids->all());
    }

    public function test_browse_lowest_price_ignores_deactivated_and_draft_tiers(): void
    {
        $event = $this->futureEvent();
        $this->tier($event, ['price' => 500]);
        $this->tier($event, ['price' => 10, 'is_active' => false, 'name' => 'Deactivated Cheap']);
        $this->tier($event, ['price' => 5, 'status' => 'draft', 'name' => 'Draft Cheap']);

        $data = collect($this->getJson('/api/events')->assertOk()->json('data'))->firstWhere('id', $event->id);
        $this->assertEquals(500, $data['ticket_price']);
        $this->assertFalse($data['is_free']);
        $names = collect($data['ticket_tiers'])->pluck('name');
        $this->assertFalse($names->contains('Deactivated Cheap'));
        $this->assertFalse($names->contains('Draft Cheap'));
    }

    public function test_browse_excludes_private_events(): void
    {
        $private = $this->futureEvent(['is_public' => false]);
        $ids = collect($this->getJson('/api/events')->assertOk()->json('data'))->pluck('id');
        $this->assertFalse($ids->contains($private->id));
    }

    public function test_browse_list_does_not_n_plus_one_pricing_windows(): void
    {
        for ($i = 0; $i < 5; $i++) {
            $event = $this->futureEvent();
            $tier = $this->tier($event, ['price' => 100]);
            PricingWindow::factory()->create([
                'event_id' => $event->id,
                'ticket_category_id' => $tier->id,
                'price' => 80,
                'is_active' => true,
                'start_date_time' => now()->subHour(),
                'end_date_time' => now()->addHour(),
            ]);
        }

        DB::enableQueryLog();
        $response = $this->getJson('/api/events')->assertOk();
        $queries = $this->applicationQueryCount();
        DB::disableQueryLog();

        $this->assertEquals(80, $response->json('data.0.ticket_price'));
        $this->assertLessThanOrEqual(8, $queries, "browse list ran {$queries} queries for 5 events (pricing-window N+1)");
    }

    public function test_browse_sort_by_price_puts_priceless_events_last(): void
    {
        $expensive = $this->futureEvent();
        $this->tier($expensive, ['price' => 900]);
        $cheap = $this->futureEvent();
        $this->tier($cheap, ['price' => 100]);
        $priceless = $this->futureEvent();

        $ids = collect($this->getJson('/api/events?sort=price_asc')->assertOk()->json('data'))->pluck('id')->all();
        $this->assertSame([$cheap->id, $expensive->id, $priceless->id], $ids);

        $ids = collect($this->getJson('/api/events?sort=price_desc')->assertOk()->json('data'))->pluck('id')->all();
        $this->assertSame([$expensive->id, $cheap->id, $priceless->id], $ids);
    }

    // ── GET /api/events/{id} ─────────────────────────────────────────

    public function test_detail_full_contract_shape(): void
    {
        $organizer = Organizer::factory()->create([
            'isPublic' => true,
            'displayName' => 'Lagos Live',
            'avatarUrl' => 'https://example.com/a.png',
        ]);
        $event = $this->futureEvent([
            'organizer_id' => $organizer->id,
            'category' => 'Music',
            'venue_name' => 'Eko Hall',
            'venue_address' => 'Victoria Island',
            'banner_image_url' => 'https://example.com/banner.jpg',
            'timezone' => 'Africa/Lagos',
            'currency' => 'NGN',
        ]);
        $tier = $this->tier($event, [
            'name' => 'Regular', 'price' => 200, 'quantity' => 10, 'sold_count' => 10,
            'min_purchase' => 1, 'max_purchase' => 4, 'max_per_customer' => 4, 'currency' => 'NGN',
        ]);
        $this->tier($event, ['name' => 'VIP', 'price' => 900, 'quantity' => 100, 'sold_count' => 3]);
        $this->tier($event, ['name' => 'Hidden Draft', 'price' => 1, 'status' => 'draft']);
        $this->tier($event, ['name' => 'Deactivated', 'price' => 1, 'is_active' => false]);

        $data = $this->getJson("/api/events/{$event->id}")->assertOk()->json('data');

        $this->assertSame('Africa/Lagos', $data['timezone']);
        $this->assertSame('Eko Hall', $data['venue_name']);
        $this->assertSame('Music', $data['category']);
        $this->assertSame('https://example.com/banner.jpg', $data['image_url']);
        $this->assertNotEmpty($data['start_datetime']);
        $this->assertSame($organizer->id, $data['organizer']['id']);
        $this->assertSame('Lagos Live', $data['organizer']['name']);
        $this->assertSame('https://example.com/a.png', $data['organizer']['avatar']);
        $this->assertTrue($data['organizer']['is_public']);

        $tiers = collect($data['ticket_tiers'])->keyBy('name');
        $this->assertSame(['Regular', 'VIP'], $tiers->keys()->all());
        $regular = $tiers['Regular'];
        $this->assertEquals(200, $regular['effective_price']);
        $this->assertSame('NGN', $regular['currency']);
        $this->assertSame(0, $regular['remaining']);
        $this->assertTrue($regular['sold_out']);
        $this->assertSame(1, $regular['min_purchase']);
        $this->assertSame(4, $regular['max_purchase']);
        $this->assertSame(4, $regular['max_per_customer']);
        $this->assertSame(97, $tiers['VIP']['remaining']);
        $this->assertFalse($tiers['VIP']['sold_out']);
    }

    public function test_detail_private_organizer_is_minimized(): void
    {
        $organizer = Organizer::factory()->create([
            'isPublic' => false,
            'displayName' => 'Secret Promoter',
            'avatarUrl' => 'https://example.com/secret.png',
        ]);
        $event = $this->futureEvent(['organizer_id' => $organizer->id]);

        $response = $this->getJson("/api/events/{$event->id}")->assertOk();
        $data = $response->json('data');
        $this->assertFalse($data['organizer']['is_public']);
        $this->assertNull($data['organizer']['name']);
        $this->assertNull($data['organizer']['avatar']);
        $this->assertNull($data['organizer']['id']);
        $this->assertStringNotContainsString('Secret Promoter', $response->getContent());
        $this->assertStringNotContainsString('secret.png', $response->getContent());
    }

    public function test_detail_draft_cancelled_private_and_non_numeric_are_404(): void
    {
        $draft = $this->futureEvent(['status' => 'draft']);
        $cancelled = $this->futureEvent(['status' => 'cancelled']);
        $private = $this->futureEvent(['is_public' => false]);

        $this->getJson("/api/events/{$draft->id}")->assertNotFound();
        $this->getJson("/api/events/{$cancelled->id}")->assertNotFound();
        $this->getJson("/api/events/{$private->id}")->assertNotFound();
        $this->getJson('/api/events/not-a-number')->assertNotFound();
        $this->getJson('/api/events/999999')->assertNotFound();
    }

    // ── GET /api/events/{id}/related ─────────────────────────────────

    public function test_related_prefers_same_category_published_upcoming_only(): void
    {
        $organizer = Organizer::factory()->create();
        $event = $this->futureEvent(['organizer_id' => $organizer->id, 'category' => 'Music']);
        $sameCategory = $this->futureEvent(['category' => 'music', 'start_datetime' => now()->addDays(9), 'end_datetime' => now()->addDays(9)->addHours(2)]);
        $sameOrganizer = $this->futureEvent(['organizer_id' => $organizer->id, 'category' => 'sports', 'start_datetime' => now()->addDays(6), 'end_datetime' => now()->addDays(6)->addHours(2)]);
        $this->futureEvent(['category' => 'Music', 'status' => 'draft']);
        Event::factory()->create([
            'status' => 'published', 'category' => 'Music',
            'start_datetime' => now()->subDays(3), 'end_datetime' => now()->subDays(3)->addHours(2),
        ]);

        $data = $this->getJson("/api/events/{$event->id}/related")->assertOk()->json('data');
        $ids = collect($data)->pluck('id')->all();
        $this->assertSame([$sameCategory->id, $sameOrganizer->id], $ids);
    }

    public function test_related_draft_source_and_non_numeric_are_404(): void
    {
        $draft = $this->futureEvent(['status' => 'draft']);
        $this->getJson("/api/events/{$draft->id}/related")->assertNotFound();
        $this->getJson('/api/events/abc/related')->assertNotFound();
    }

    // ── Features public API leaks ────────────────────────────────────

    public function test_features_public_endpoints_do_not_leak_unpublished_tiers_or_private_organizer(): void
    {
        $organizer = Organizer::factory()->create([
            'isPublic' => false,
            'displayName' => 'Hidden Org',
            'avatarUrl' => 'https://example.com/hidden.png',
        ]);
        $event = $this->futureEvent(['organizer_id' => $organizer->id]);
        $this->tier($event, ['name' => 'Public Tier', 'price' => 300]);
        $this->tier($event, ['name' => 'Draft Tier', 'price' => 1, 'status' => 'draft']);
        $this->tier($event, ['name' => 'Deactivated Tier', 'price' => 2, 'is_active' => false]);

        foreach (["/api/public/events/{$event->id}", '/api/public/events'] as $url) {
            $response = $this->getJson($url)->assertOk();
            $body = $response->getContent();
            $this->assertStringNotContainsString('Draft Tier', $body, $url);
            $this->assertStringNotContainsString('Deactivated Tier', $body, $url);
            $this->assertStringNotContainsString('Hidden Org', $body, $url);
            $this->assertStringNotContainsString('hidden.png', $body, $url);
        }

        $tiers = $this->getJson("/api/public/events/{$event->id}/ticket-tiers")->assertOk()->json('data');
        $this->assertSame(['Public Tier'], collect($tiers)->pluck('name')->all());

        $pricing = $this->getJson("/api/public/events/{$event->id}/pricing")->assertOk()->json('data');
        $this->assertSame(['Public Tier'], collect($pricing['ticket_tiers'])->pluck('name')->all());

        $filters = $this->getJson('/api/public/events/filters')->assertOk()->json('data');
        $this->assertEquals(300, $filters['price_range']['min']);
    }

    public function test_features_index_validation_and_per_page_clamp(): void
    {
        $this->futureEvent();
        $this->futureEvent();

        $this->getJson('/api/public/events?category[]=music')->assertStatus(422);
        $this->getJson('/api/public/events?min_price=abc')->assertStatus(422);
        $this->getJson('/api/public/events?date_range=custom&start_date=not-a-date')->assertStatus(422);

        $response = $this->getJson('/api/public/events?per_page=0')->assertOk();
        $this->assertCount(1, $response->json('data'));
        $response->assertJsonPath('meta.per_page', 1);
    }

    public function test_features_by_category_case_insensitive(): void
    {
        $event = $this->futureEvent(['category' => 'Music']);
        $data = $this->getJson('/api/public/events/category/music')->assertOk()->json('data');
        $this->assertSame([$event->id], collect($data)->pluck('id')->all());
    }

    public function test_public_pricing_endpoint_excludes_unpublished_tiers_and_non_numeric_404(): void
    {
        $event = $this->futureEvent();
        $this->tier($event, ['name' => 'Public Tier', 'price' => 300]);
        $draftTier = $this->tier($event, ['name' => 'Draft Tier', 'price' => 1, 'status' => 'draft']);

        $response = $this->getJson("/api/events/{$event->id}/pricing")->assertOk();
        $this->assertArrayNotHasKey((string) $draftTier->id, $response->json('effective_pricing'));

        $this->getJson('/api/events/abc/pricing')->assertNotFound();
    }

    public function test_organizer_public_events_exclude_private_events(): void
    {
        $organizer = Organizer::factory()->create(['isPublic' => true]);
        $public = $this->futureEvent(['organizer_id' => $organizer->id]);
        $this->futureEvent(['organizer_id' => $organizer->id, 'is_public' => false, 'title' => 'Private Event']);
        $this->futureEvent(['organizer_id' => $organizer->id, 'status' => 'draft', 'title' => 'Draft Event']);

        $response = $this->getJson("/api/organizers/{$organizer->id}/events")->assertOk();
        $ids = collect($response->json('events'))->pluck('id')->all();
        $this->assertSame([$public->id], $ids);
        $this->assertStringNotContainsString('Private Event', $response->getContent());

        $this->getJson('/api/organizers/not-a-number/events')->assertNotFound();
        $this->getJson('/api/organizers/not-a-number')->assertNotFound();
    }

    // ── Calendar ─────────────────────────────────────────────────────

    public function test_calendar_summary_has_no_draft_or_cancelled_aggregate(): void
    {
        $this->futureEvent(['start_datetime' => now()->addDays(2), 'end_datetime' => now()->addDays(2)->addHours(2)]);
        Event::factory()->create(['status' => 'draft', 'start_datetime' => now()->addDays(2), 'end_datetime' => now()->addDays(2)->addHours(2)]);
        Event::factory()->create(['status' => 'cancelled', 'start_datetime' => now()->addDays(2), 'end_datetime' => now()->addDays(2)->addHours(2)]);

        $start = now()->toDateString();
        $end = now()->addDays(7)->toDateString();
        $summary = $this->getJson("/api/events/public/calendar/range?start_date={$start}&end_date={$end}")
            ->assertOk()->json('data.summary');

        $this->assertNotEmpty($summary);
        foreach ($summary as $row) {
            $this->assertArrayNotHasKey('draft_events', $row);
            $this->assertArrayNotHasKey('cancelled_events', $row);
        }
        $this->assertSame(1, collect($summary)->sum('published_events'));
        $this->assertSame(1, collect($summary)->sum('total_events'));
    }

    public function test_calendar_day_endpoint_is_timezone_correct(): void
    {
        // 23:30 UTC Sep 20 = 00:30 Sep 21 in Africa/Lagos.
        $event = Event::factory()->create([
            'status' => 'published', 'is_public' => true,
            'start_datetime' => '2026-09-20 23:30:00',
            'end_datetime' => '2026-09-21 02:30:00',
        ]);

        $ids = collect($this->getJson('/api/events/public/calendar/day/2026-09-21?timezone=Africa/Lagos')
            ->assertOk()->json('data.events.data'))->pluck('id');
        $this->assertTrue($ids->contains($event->id), 'event should appear on its Lagos-local day');

        $ids = collect($this->getJson('/api/events/public/calendar/day/2026-09-20?timezone=Africa/Lagos')
            ->assertOk()->json('data.events.data'))->pluck('id');
        $this->assertFalse($ids->contains($event->id), 'event must not leak into the previous Lagos day');
    }

    public function test_calendar_day_impossible_date_is_rejected(): void
    {
        $this->getJson('/api/events/public/calendar/day/2026-02-30')->assertStatus(400);
        $this->getJson('/api/events/public/calendar/day/2026-13-01')->assertStatus(400);
        $this->getJson('/api/events/public/calendar?date=2026-02-30')->assertStatus(422);
    }

    public function test_calendar_min_price_uses_effective_price_and_tier_currency(): void
    {
        $event = $this->futureEvent(['currency' => 'NGN']);
        $tier = $this->tier($event, ['price' => 500, 'currency' => 'USD']);
        // Expired window must not make the event look cheap/free.
        PricingWindow::factory()->create([
            'event_id' => $event->id,
            'ticket_category_id' => $tier->id,
            'price' => 10,
            'is_active' => true,
            'start_date_time' => now()->subDays(5),
            'end_date_time' => now()->subDays(4),
        ]);
        // Future window likewise.
        PricingWindow::factory()->create([
            'event_id' => $event->id,
            'ticket_category_id' => $tier->id,
            'price' => 20,
            'is_active' => true,
            'start_date_time' => now()->addDays(4),
            'end_date_time' => now()->addDays(5),
        ]);

        $start = now()->toDateString();
        $end = now()->addDays(10)->toDateString();
        $data = collect($this->getJson("/api/events/public/calendar/range?start_date={$start}&end_date={$end}")
            ->assertOk()->json('data.events.data'))->firstWhere('id', $event->id);

        $this->assertEquals(500, $data['min_price']);
        $this->assertSame('USD', $data['currency']);
        $this->assertFalse($data['is_free']);
    }

    public function test_calendar_free_only_when_truly_free_and_null_price_otherwise(): void
    {
        $free = $this->futureEvent();
        $this->tier($free, ['price' => 0, 'currency' => 'NGN']);

        $noTiers = $this->futureEvent(['currency' => 'GBP']);
        PricingWindow::factory()->create([
            'event_id' => $noTiers->id,
            'ticket_category_id' => null,
            'price' => 10,
            'is_active' => true,
            'start_date_time' => now()->subDays(5),
            'end_date_time' => now()->subDays(4),
        ]);

        $start = now()->toDateString();
        $end = now()->addDays(10)->toDateString();
        $events = collect($this->getJson("/api/events/public/calendar/range?start_date={$start}&end_date={$end}")
            ->assertOk()->json('data.events.data'))->keyBy('id');

        $this->assertEquals(0, $events[$free->id]['min_price']);
        $this->assertTrue($events[$free->id]['is_free']);
        $this->assertNull($events[$noTiers->id]['min_price']);
        $this->assertFalse($events[$noTiers->id]['is_free']);
        $this->assertSame('GBP', $events[$noTiers->id]['currency']);
    }
}

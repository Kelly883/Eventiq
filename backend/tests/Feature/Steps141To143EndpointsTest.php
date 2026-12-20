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
use Tests\TestCase;

/**
 * PRD steps 141 (pricing), 142 (inventory), 143 (analytics) regression
 * coverage for the gaps fixed in that pass. Existing suites cover the
 * base contracts; these pin the new behaviour.
 */
class Steps141To143EndpointsTest extends TestCase
{
    use RefreshDatabase;

    private User $organizerUser;
    private Organizer $organizer;
    private Event $event;
    private TicketTier $tier;
    private TicketTier $tier2;
    private string $token;
    private string $otherToken;

    protected function setUp(): void
    {
        parent::setUp();

        $organizerRole = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        $this->organizerUser = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        $this->organizer = Organizer::factory()->create(['user_id' => $this->organizerUser->id]);
        $this->token = $this->organizerUser->createToken('t')->plainTextToken;

        $other = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        Organizer::factory()->create(['user_id' => $other->id]);
        $this->otherToken = $other->createToken('o')->plainTextToken;

        $this->event = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'status' => 'live',
            'capacity' => 500,
            'start_datetime' => now()->addDays(20),
            'end_datetime' => now()->addDays(21),
        ]);
        $this->tier = TicketTier::factory()->create([
            'event_id' => $this->event->id, 'name' => 'General', 'price' => 100,
            'quantity' => 100, 'sold_count' => 0, 'currency' => 'NGN',
            'status' => 'published', 'is_active' => true,
        ]);
        $this->tier2 = TicketTier::factory()->create([
            'event_id' => $this->event->id, 'name' => 'VIP', 'price' => 200,
            'quantity' => 50, 'sold_count' => 0, 'currency' => 'NGN',
            'status' => 'published', 'is_active' => true,
        ]);
    }

    private function asOrganizer()
    {
        return $this->withHeader('Authorization', 'Bearer ' . $this->token);
    }

    private function windowPayload(array $overrides = []): array
    {
        return array_merge([
            'window_name' => 'Early',
            'ticket_category_id' => $this->tier->id,
            'start_date_time' => now()->addDay()->toDateTimeString(),
            'end_date_time' => now()->addDays(5)->toDateTimeString(),
            'price' => 80,
        ], $overrides);
    }

    // ── Step 141: pricing ─────────────────────────────────────────────

    public function test_window_ending_after_event_end_is_422(): void
    {
        $this->asOrganizer()->postJson(
            "/api/organizer/events/{$this->event->id}/pricing-windows",
            $this->windowPayload(['end_date_time' => now()->addDays(22)->toDateTimeString()])
        )->assertStatus(422)->assertJsonValidationErrors(['end_date_time']);
    }

    public function test_non_owner_gets_403_not_validation_probing(): void
    {
        // Invalid payload (tier of another event, past dates): ownership
        // is checked before validation, so this is 403, never 422.
        $this->withHeader('Authorization', 'Bearer ' . $this->otherToken)->postJson(
            "/api/organizer/events/{$this->event->id}/pricing-windows",
            $this->windowPayload(['ticket_category_id' => 999999, 'price' => -1])
        )->assertStatus(403);
    }

    public function test_show_window_from_other_event_is_404(): void
    {
        $otherEvent = Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'status' => 'live',
            'start_datetime' => now()->addDays(20), 'end_datetime' => now()->addDays(21),
        ]);
        $window = PricingWindow::factory()->create([
            'event_id' => $otherEvent->id, 'ticket_category_id' => $this->tier->id,
        ]);

        $this->asOrganizer()
            ->getJson("/api/organizer/events/{$this->event->id}/pricing-windows/{$window->id}")
            ->assertStatus(404);
    }

    public function test_list_category_id_alias_and_per_page_cap(): void
    {
        PricingWindow::factory()->create(['event_id' => $this->event->id, 'ticket_category_id' => $this->tier->id]);
        PricingWindow::factory()->create(['event_id' => $this->event->id, 'ticket_category_id' => $this->tier2->id]);

        $response = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/pricing-windows?categoryId={$this->tier2->id}&per_page=9999"
        );
        $response->assertStatus(200);
        $this->assertCount(1, $response->json('data'));
        $this->assertSame(50, $response->json('meta.per_page'));
    }

    public function test_partial_patch_single_date_uses_merged_window(): void
    {
        $created = $this->asOrganizer()->postJson(
            "/api/organizer/events/{$this->event->id}/pricing-windows", $this->windowPayload()
        )->assertStatus(201);
        $id = $created->json('data.id');

        // Only end provided, still after existing start: valid.
        $this->asOrganizer()->patchJson(
            "/api/organizer/events/{$this->event->id}/pricing-windows/{$id}",
            ['end_date_time' => now()->addDays(6)->toDateTimeString()]
        )->assertStatus(200);

        // Only end provided, before existing start: 422.
        $this->asOrganizer()->patchJson(
            "/api/organizer/events/{$this->event->id}/pricing-windows/{$id}",
            ['end_date_time' => now()->addHours(12)->toDateTimeString()]
        )->assertStatus(422)->assertJsonValidationErrors(['end_date_time']);

        // Explicit null for a NOT NULL column: 422, not 500.
        $this->asOrganizer()->patchJson(
            "/api/organizer/events/{$this->event->id}/pricing-windows/{$id}",
            ['is_active' => null]
        )->assertStatus(422);
    }

    public function test_preview_max_windows_is_capped(): void
    {
        $response = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/pricing/preview?max_windows=99999"
        );
        $response->assertStatus(200)->assertJsonPath('max_windows', 200);
    }

    public function test_pricing_write_rate_limit_is_10_per_minute(): void
    {
        $created = $this->asOrganizer()->postJson(
            "/api/organizer/events/{$this->event->id}/pricing-windows", $this->windowPayload()
        )->assertStatus(201);
        $id = $created->json('data.id');

        // 1 create + 9 deletes = 10 writes; the 11th is throttled.
        for ($i = 0; $i < 9; $i++) {
            $this->asOrganizer()->deleteJson("/api/organizer/events/{$this->event->id}/pricing-windows/{$id}");
        }
        $this->asOrganizer()
            ->deleteJson("/api/organizer/events/{$this->event->id}/pricing-windows/{$id}")
            ->assertStatus(429);
    }

    public function test_attendee_pricing_includes_next_price_and_quantity(): void
    {
        PricingWindow::factory()->create([
            'event_id' => $this->event->id, 'ticket_category_id' => $this->tier->id,
            'start_date_time' => now()->subDay(), 'end_date_time' => now()->addDays(2),
            'price' => 80, 'quantity_limit' => 10, 'quantity_sold' => 3, 'is_active' => true,
        ]);
        PricingWindow::factory()->create([
            'event_id' => $this->event->id, 'ticket_category_id' => $this->tier->id,
            'start_date_time' => now()->addDays(3), 'end_date_time' => now()->addDays(6),
            'price' => 90, 'quantity_limit' => 10, 'quantity_sold' => 0, 'is_active' => true,
        ]);

        $response = $this->getJson("/api/events/{$this->event->id}/pricing");
        $response->assertStatus(200);
        $pricing = $response->json("effective_pricing.{$this->tier->id}");
        $this->assertEquals(80.0, $pricing['current_price']);
        $this->assertEquals(90.0, $pricing['next_price']);
        $this->assertSame(7, $pricing['quantity_available']);
    }

    // ── Step 142: inventory ───────────────────────────────────────────

    public function test_inventory_summary_materialises_rows_from_tiers(): void
    {
        $this->assertSame(0, TicketInventory::count());
        $response = $this->asOrganizer()->getJson("/api/organizer/events/{$this->event->id}/inventory/summary");
        $response->assertStatus(200)
            ->assertJsonPath('totalCapacity', 150)
            ->assertJsonPath('totalTiers', 2)
            ->assertJsonPath('tiersTruncated', false);
        $this->assertSame(2, TicketInventory::count());
    }

    public function test_adjust_syncs_tier_quantity_and_respects_sold_count_floor(): void
    {
        $this->tier->update(['sold_count' => 40]);

        // Below live sold_count: rejected even though inventory row is new.
        $this->asOrganizer()->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust", [
            'tierIdOrWindowId' => (string) $this->tier->id, 'newQuantity' => 30,
        ])->assertStatus(400);

        $this->asOrganizer()->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust", [
            'tierIdOrWindowId' => (string) $this->tier->id, 'newQuantity' => 120,
        ])->assertStatus(200)->assertJsonPath('previousQuantity', 100);

        // Checkout caps on tier.quantity: the adjustment must land there.
        $this->assertSame(120, (int) $this->tier->fresh()->quantity);
    }

    public function test_window_adjust_does_not_shrink_tier_allocation(): void
    {
        $window = PricingWindow::factory()->create([
            'event_id' => $this->event->id, 'ticket_category_id' => $this->tier->id,
            'quantity_limit' => 10, 'quantity_sold' => 0,
        ]);
        $this->asOrganizer()->getJson("/api/organizer/events/{$this->event->id}/inventory/summary")->assertStatus(200);

        $this->asOrganizer()->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust", [
            'tierIdOrWindowId' => (string) $window->id, 'newQuantity' => 20,
        ])->assertStatus(200);

        $row = TicketInventory::where('ticket_tier_id', $this->tier->id)->first();
        $this->assertSame(100, (int) $row->total_allocated);
    }

    public function test_audit_log_rejects_malformed_filters_and_idempotency_mismatch_conflicts(): void
    {
        $this->asOrganizer()->getJson("/api/organizer/events/{$this->event->id}/inventory/audit-log?tierFilter=abc")
            ->assertStatus(400);
        $this->asOrganizer()->getJson("/api/organizer/events/{$this->event->id}/inventory/audit-log?organizerFilter=abc")
            ->assertStatus(400);

        $headers = ['Authorization' => 'Bearer ' . $this->token, 'Idempotency-Key' => 'k1'];
        $this->withHeaders($headers)->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust", [
            'tierIdOrWindowId' => (string) $this->tier->id, 'newQuantity' => 110,
        ])->assertStatus(200);
        $this->withHeaders($headers)->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust", [
            'tierIdOrWindowId' => (string) $this->tier->id, 'newQuantity' => 130,
        ])->assertStatus(409);
    }

    public function test_inventory_csv_escapes_formula_cells(): void
    {
        $this->tier->update(['name' => '=2+5']);
        $response = $this->asOrganizer()->get("/api/organizer/events/{$this->event->id}/inventory/export?format=csv");
        $response->assertStatus(200);
        $this->assertStringContainsString("'=2+5", $response->streamedContent());
    }

    // ── Step 143: analytics ───────────────────────────────────────────

    private function makeOrder(int $quantity, float $unitPrice, $createdAt): void
    {
        $order = Order::factory()->create([
            'event_id' => $this->event->id, 'status' => 'completed',
            'currency' => 'NGN', 'total_amount' => $quantity * $unitPrice,
        ]);
        $order->forceFill(['created_at' => $createdAt, 'updated_at' => $createdAt])->save();
        OrderItem::create([
            'order_id' => $order->id, 'ticket_tier_id' => $this->tier->id,
            'quantity' => $quantity, 'unit_price' => $unitPrice,
        ]);
    }

    public function test_summary_trends_compare_previous_equal_period(): void
    {
        $this->makeOrder(2, 100, now()->subDays(10)); // previous period
        $this->makeOrder(4, 100, now()->subDay());    // current period

        $start = now()->subDays(6)->format('Y-m-d');
        $end = now()->format('Y-m-d');
        $response = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/analytics/summary?startDate={$start}&endDate={$end}"
        );
        $response->assertStatus(200);
        $this->assertNotNull($response->json('data.lastUpdatedAt'));
        $trend = collect($response->json('data.trends_by_currency'))->firstWhere('currency', 'NGN');
        $this->assertSame('up', $trend['revenueTrend']);
        $this->assertSame('up', $trend['ticketsTrend']);
        $this->assertEquals(200.0, $trend['previousNet']);
        $this->assertSame(2, $trend['previousNetTickets']);
    }

    public function test_sales_velocity_granularity_alias_and_cumulative_points(): void
    {
        $this->makeOrder(3, 100, now()->subDays(2));
        $this->makeOrder(2, 100, now()->subDay());

        $start = now()->subDays(6)->format('Y-m-d');
        $end = now()->format('Y-m-d');
        $response = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/analytics/sales-velocity?granularity=day&startDate={$start}&endDate={$end}"
        );
        $response->assertStatus(200)->assertJsonPath('granularity', 'day');
        $points = $response->json('dataPoints');
        $this->assertNotEmpty($points);
        $last = end($points);
        $this->assertSame(5, $last['cumulativeSales']);
        $this->assertEquals(500.0, $last['cumulativeRevenue']);
        $this->assertNotNull($response->json('lastUpdatedAt'));
    }
}

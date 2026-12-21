<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Permission;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Batch D (steps 216-225): analytics tier filter + transaction
 * pagination (225) and admin user permission-status filter (219).
 */
class BatchDFailOpenRemediationTest extends TestCase
{
    use RefreshDatabase;

    private string $token;
    private Event $event;
    private TicketTier $tierA;
    private TicketTier $tierB;

    protected function setUp(): void
    {
        parent::setUp();
        $organizerRole = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);

        $user = User::factory()->create(['role' => 'organizer', 'role_id' => $organizerRole->id]);
        $organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $this->token = $user->createToken('test')->plainTextToken;

        $this->event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published', 'capacity' => 100,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $this->tierA = TicketTier::factory()->create([
            'event_id' => $this->event->id, 'name' => 'General', 'price' => 50, 'currency' => 'NGN',
        ]);
        $this->tierB = TicketTier::factory()->create([
            'event_id' => $this->event->id, 'name' => 'VIP', 'price' => 200, 'currency' => 'NGN',
        ]);
    }

    private function makeOrder(TicketTier $tier, int $qty, float $unit): Order
    {
        $order = Order::factory()->create([
            'event_id' => $this->event->id, 'status' => 'completed',
            'currency' => 'NGN', 'total_amount' => $qty * $unit,
            'payment_gateway' => 'paystack',
        ]);
        $order->forceFill([
            'created_at' => now()->subDay(), 'updated_at' => now()->subDay(),
        ])->save();
        OrderItem::create([
            'order_id' => $order->id, 'ticket_tier_id' => $tier->id,
            'quantity' => $qty, 'unit_price' => $unit,
        ]);

        return $order;
    }

    private function asOrganizer()
    {
        return $this->withHeader('Authorization', 'Bearer '.$this->token);
    }

    public function test_summary_tier_filter_scopes_totals_and_lists_available_tiers(): void
    {
        $this->makeOrder($this->tierA, 4, 50);   // 200
        $this->makeOrder($this->tierB, 2, 200);  // 400

        $all = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/analytics/summary"
        )->assertOk();
        $this->assertEquals(600.0, collect($all->json('data.totals_by_currency'))
            ->firstWhere('currency', 'NGN')['gross']);
        $this->assertCount(2, $all->json('data.available_tiers'));

        $filtered = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/analytics/summary?tier_id={$this->tierB->id}"
        )->assertOk();
        $totals = collect($filtered->json('data.totals_by_currency'))->firstWhere('currency', 'NGN');
        $this->assertEquals(400.0, $totals['gross']);
        $this->assertSame(2, $totals['tickets_sold']);
        $this->assertSame(1, $totals['orders']);
        $this->assertSame($this->tierB->id, $filtered->json('data.tier_id'));
        // Dropdown source stays unfiltered.
        $this->assertCount(2, $filtered->json('data.available_tiers'));
    }

    public function test_summary_rejects_tier_from_another_event(): void
    {
        $otherEvent = Event::factory()->create([
            'organizer_id' => $this->event->organizer_id, 'status' => 'published',
            'start_datetime' => now()->addDays(5),
            'end_datetime' => now()->addDays(5)->addHours(2),
        ]);
        $foreign = TicketTier::factory()->create([
            'event_id' => $otherEvent->id, 'name' => 'Foreign', 'price' => 10, 'currency' => 'NGN',
        ]);

        $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/analytics/summary?tier_id={$foreign->id}"
        )->assertStatus(422)->assertJsonValidationErrors('tier_id');
    }

    public function test_detailed_transactions_paginate_and_filter_by_tier(): void
    {
        for ($i = 0; $i < 3; $i++) {
            $this->makeOrder($this->tierA, 1, 50);
        }
        $this->makeOrder($this->tierB, 1, 200);

        $page1 = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/analytics/detailed?transactions_page=1&transactions_per_page=2"
        )->assertOk();
        $this->assertCount(2, $page1->json('data.tabs.transactions'));
        $this->assertSame(4, $page1->json('data.tabs.transactions_total'));
        $this->assertSame(2, $page1->json('data.tabs.transactions_last_page'));

        $page2 = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/analytics/detailed?transactions_page=2&transactions_per_page=2"
        )->assertOk();
        $this->assertCount(2, $page2->json('data.tabs.transactions'));
        $ids1 = collect($page1->json('data.tabs.transactions'))->pluck('id');
        $ids2 = collect($page2->json('data.tabs.transactions'))->pluck('id');
        $this->assertTrue($ids1->intersect($ids2)->isEmpty());

        $tierOnly = $this->asOrganizer()->getJson(
            "/api/organizer/events/{$this->event->id}/analytics/detailed?tier_id={$this->tierB->id}"
        )->assertOk();
        $this->assertSame(1, $tierOnly->json('data.tabs.transactions_total'));
        $this->assertEquals(200.0, $tierOnly->json('data.tabs.transactions.0.total'));
    }

    public function test_admin_user_list_permission_status_filter(): void
    {
        $adminRole = Role::where('name', 'admin')->first();
        $admin = User::factory()->create(['role' => 'admin', 'role_id' => $adminRole->id]);
        $token = $admin->createToken('admin')->plainTextToken;

        $withPerm = User::factory()->create(['role' => 'attendee']);
        $permission = Permission::firstOrCreate(
            ['name' => 'batch-d.test'],
            ['description' => 'Batch D test permission']
        );
        $withPerm->permissions()->attach($permission->id);
        User::factory()->create(['role' => 'attendee']);

        $direct = $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/admin/users/list?permission_status=direct')->assertOk();
        $directIds = collect($direct->json('users'))->pluck('id');
        $this->assertTrue($directIds->contains($withPerm->id));
        foreach ($direct->json('users') as $row) {
            $this->assertGreaterThan(0, $row['permissionCount']);
        }

        $none = $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/admin/users/list?permission_status=none')->assertOk();
        $this->assertFalse(collect($none->json('users'))->pluck('id')->contains($withPerm->id));

        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/admin/users/list?permission_status=bogus')
            ->assertStatus(400);
    }
}

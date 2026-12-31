<?php

namespace Tests\Feature;

use App\Features\admin\Support\AdminApprovalService;
use App\Features\admin\Support\EventCancellationService;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payouts\Models\Payout;
use App\Features\Pricing\Models\PricingWindow;
use App\Features\Pricing\Services\EffectivePricingService;
use App\Features\Ticketing\Services\TicketTierService;
use App\Models\AdminApprovalRequest;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/**
 * Residual ("partial") fixes for security-audit 2026-12-30
 * findings #54/#55, #60, #69, #97, #99, #101. Migration
 * residuals #80/#81 are in SecurityAuditPartialsBMigrationsTest.
 */
class SecurityAuditPartialsBTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
    }

    private function makeUser(string $role = 'attendee'): User
    {
        $user = User::factory()->create([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ]);
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user->fresh();
    }

    private function makeOrganizer(): array
    {
        $user = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $user->id, 'userId' => $user->id,
            'displayName' => 'Amaka Events', 'isPublic' => true,
        ]);

        return [$user, $organizer];
    }

    // ---- #54/#55 atomic cap + trashed -----------------------------

    public function test_54_55_create_and_restore_within_cap_are_atomic_bounds(): void
    {
        $user = User::factory()->create();
        PaymentMethod::factory()->count(PaymentMethod::MAX_PER_USER - 1)
            ->for($user)->create();
        $trashed = PaymentMethod::factory()->for($user)->create();
        $trashed->delete();

        // One slot left: restore wins it, the next create is capped.
        $this->assertTrue($trashed->restoreWithinCap());
        $this->assertNull(PaymentMethod::createWithinCap([
            'user_id' => $user->id, 'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'sig_over_cap', 'reusable' => false,
        ]));
        $this->assertSame(PaymentMethod::MAX_PER_USER,
            PaymentMethod::where('user_id', $user->id)->count());

        // At cap, restoring another trashed method is refused and
        // the row stays trashed (no unchecked winner-branch restore).
        $other = PaymentMethod::factory()->for($user)->create([
            'gateway_payment_method_id' => 'sig_trashed_at_cap',
        ]);
        // Factory create bypasses the cap; trash it to model a
        // previously deleted method, then free nothing.
        $other->delete();
        PaymentMethod::where('user_id', $user->id)
            ->whereKeyNot($other->id)->limit(1)->delete();
        // Back to exactly MAX active after the delete above? The
        // factory row made MAX+1 active, deleting it and one more
        // leaves MAX-1; top back up to MAX first.
        PaymentMethod::factory()->for($user)->create();
        $this->assertSame(PaymentMethod::MAX_PER_USER,
            PaymentMethod::where('user_id', $user->id)->count());
        $this->assertFalse($other->fresh()->restoreWithinCap());
        $this->assertTrue($other->fresh()->trashed());
    }

    public function test_54_55_trashed_rows_are_pruned_on_create(): void
    {
        $user = User::factory()->create();
        for ($i = 0; $i < PaymentMethod::MAX_PER_USER + 5; $i++) {
            $method = PaymentMethod::factory()->for($user)->create();
            DB::table('payment_methods')->where('id', $method->id)
                ->update(['deleted_at' => now()->subMinutes(100 - $i)]);
        }

        $created = PaymentMethod::createWithinCap([
            'user_id' => $user->id, 'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'sig_prune_trigger', 'reusable' => false,
        ]);
        $this->assertNotNull($created);
        $this->assertSame(PaymentMethod::MAX_PER_USER,
            PaymentMethod::onlyTrashed()->where('user_id', $user->id)->count());
    }

    public function test_54_55_http_readd_trashed_at_cap_is_422(): void
    {
        $user = User::factory()->create();
        PaymentMethod::factory()->count(PaymentMethod::MAX_PER_USER)
            ->for($user)->create();
        $trashed = PaymentMethod::factory()->for($user)->create([
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'sig_readd_at_cap',
        ]);
        $trashed->delete();

        Sanctum::actingAs($user);
        $this->postJson('/api/user/payment-methods', [
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'sig_readd_at_cap', 'last_four' => '4242',
        ])->assertStatus(422);
        $this->assertTrue($trashed->fresh()->trashed());
    }

    // ---- #60 pricing-window cap + legacy eager ---------------------

    public function test_60_restore_window_at_tier_cap_is_422_and_create_is_capped(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'is_public' => true, 'end_datetime' => now()->addDays(90),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published', 'is_active' => true,
        ]);
        for ($i = 0; $i < PricingWindow::MAX_PER_TIER; $i++) {
            PricingWindow::create([
                'event_id' => $event->id, 'ticket_category_id' => $tier->id,
                'window_name' => "W{$i}", 'price' => 1000, 'is_active' => false,
                'start_date_time' => now()->addDays($i + 1),
                'end_date_time' => now()->addDays($i + 1)->addHours(1),
            ]);
        }
        $trashed = PricingWindow::create([
            'event_id' => $event->id, 'ticket_category_id' => $tier->id,
            'window_name' => 'Trashed', 'price' => 1000, 'is_active' => false,
            'start_date_time' => now()->addDays(80),
            'end_date_time' => now()->addDays(80)->addHours(1),
        ]);
        $trashed->delete();

        $this->assertNull(PricingWindow::createWithinCap([
            'event_id' => $event->id, 'ticket_category_id' => $tier->id,
            'window_name' => 'Over cap', 'price' => 1000, 'is_active' => false,
            'quantity_sold' => 0,
            'start_date_time' => now()->addDays(81),
            'end_date_time' => now()->addDays(81)->addHours(1),
        ]));

        Sanctum::actingAs($user);
        $this->postJson(
            "/api/organizer/events/{$event->id}/pricing-windows/{$trashed->id}/restore"
        )->assertStatus(422);
        $this->assertTrue($trashed->fresh()->trashed());
    }

    public function test_60_public_eager_bounds_legacy_windows_and_tiers(): void
    {
        [, $organizer] = $this->makeOrganizer();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'is_public' => true, 'end_datetime' => now()->addDays(365),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published', 'is_active' => true,
        ]);
        // Legacy rows beyond every cap, created directly.
        for ($i = 0; $i < PricingWindow::MAX_PER_TIER + 10; $i++) {
            PricingWindow::create([
                'event_id' => $event->id, 'ticket_category_id' => $tier->id,
                'window_name' => "Future{$i}", 'price' => 1000, 'is_active' => true,
                'start_date_time' => now()->addDays($i + 1),
                'end_date_time' => now()->addDays($i + 1)->addHours(1),
            ]);
        }
        for ($i = 0; $i < 10; $i++) {
            PricingWindow::create([
                'event_id' => $event->id, 'ticket_category_id' => $tier->id,
                'window_name' => "Expired{$i}", 'price' => 1000, 'is_active' => true,
                'start_date_time' => now()->subDays($i + 2),
                'end_date_time' => now()->subDays($i + 1),
            ]);
        }

        $loaded = Event::with([
            'ticketTiers' => fn ($q) => $q->publicEager(),
            'ticketTiers.pricingWindows' => fn ($q) => $q->publicEager(),
        ])->find($event->id);
        $this->assertSame(PricingWindow::MAX_PER_TIER,
            $loaded->ticketTiers->first()->pricingWindows->count());

        // Explicit unique names: faker names collide under the
        // (event_id, name) active-tier unique index on Postgres.
        for ($i = 0; $i < 105; $i++) {
            TicketTier::factory()->create([
                'event_id' => $event->id, 'name' => "Tier {$i}",
                'status' => 'published', 'is_active' => true,
            ]);
        }
        $loaded = Event::with(['ticketTiers' => fn ($q) => $q->publicEager()])
            ->find($event->id);
        $this->assertSame(100, $loaded->ticketTiers->count());
    }

    // ---- #69 cancellation chunks, no nested transaction ------------

    public function test_69_cancellation_chunks_beyond_one_batch_and_is_idempotent(): void
    {
        Queue::fake();
        $admin = $this->makeUser('admin');
        [, $organizer] = $this->makeOrganizer();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);
        $order = Order::factory()->create([
            'event_id' => $event->id, 'total_amount' => 0,
            'subtotal' => 0, 'status' => 'pending',
        ]);
        Ticket::factory()->count(250)->create([
            'event_id' => $event->id, 'ticket_tier_id' => $tier->id,
            'status' => 'valid', 'order_id' => $order->id, 'user_id' => null,
        ]);

        $levelBefore = DB::transactionLevel(); // RefreshDatabase wrapper
        $result = app(EventCancellationService::class)
            ->cancel($event, 'test', $admin);
        $this->assertSame(250, $result['tickets_voided']);
        $this->assertSame($levelBefore, DB::transactionLevel(),
            'cancellation must not open (or leak) its own transaction');
        $this->assertSame(0, Ticket::where('event_id', $event->id)
            ->where('status', 'valid')->count());

        $again = app(EventCancellationService::class)
            ->cancel($event->fresh(), 'test', $admin, approvalExecuted: true);
        $this->assertSame(0, $again['tickets_voided']);
    }

    public function test_69_maker_checker_approval_executes_cancellation(): void
    {
        Queue::fake();
        $maker = $this->makeUser('admin');
        $checker = $this->makeUser('admin');
        [, $organizer] = $this->makeOrganizer();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);
        $buyer = $this->makeUser();
        $order = Order::create([
            'user_id' => $buyer->id, 'event_id' => $event->id,
            'total_amount' => 5000, 'subtotal' => 5000, 'currency' => 'NGN',
            'status' => 'completed', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_'.Str::uuid(),
        ]);
        Ticket::factory()->create([
            'event_id' => $event->id, 'ticket_tier_id' => $tier->id,
            'status' => 'valid', 'order_id' => $order->id,
            'user_id' => $buyer->id,
        ]);

        $svc = app(AdminApprovalService::class);
        $approval = $svc->request(
            AdminApprovalRequest::TYPE_EVENT_CANCEL,
            $maker, 'event', (string) $event->id,
            ['reason' => 'Venue closed'], 'Venue closed'
        );
        $levelBefore = DB::transactionLevel();
        $outcome = $svc->approve($approval, $checker);

        $this->assertSame(AdminApprovalRequest::STATUS_APPROVED,
            $outcome['approval']->status);
        $this->assertSame('cancelled', $event->fresh()->status);
        $this->assertSame(1, $outcome['result']['tickets_voided']);
        $this->assertSame(1, $outcome['result']['refunds_queued']);
        $this->assertSame($levelBefore, DB::transactionLevel());
    }

    // ---- #97 profile-delete phantom blockers ------------------------

    public function test_97_soft_deleted_payout_and_event_do_not_phantom_block(): void
    {
        [$user, $organizer] = $this->makeOrganizer();

        $payout = Payout::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'failed',
        ]);
        $payout->delete();

        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addDays(5),
            'end_datetime' => now()->addDays(5)->addHours(3),
        ]);
        $event->delete();

        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertOk();
        $this->assertNotNull(
            DB::table('organizers')->where('id', $organizer->id)->value('deletedAt')
        );
    }

    // ---- #99 re-reserve lost claim / compensation -------------------

    private function pricingOrderWithItems(array $windowSpecs): array
    {
        $buyer = $this->makeUser();
        $event = Event::factory()->create(['status' => 'published']);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'quantity' => 100, 'sold_count' => 0, 'price' => 1000,
        ]);
        $order = Order::create([
            'user_id' => $buyer->id, 'event_id' => $event->id,
            'total_amount' => 2000, 'subtotal' => 2000, 'currency' => 'NGN',
            'status' => 'expired', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_'.Str::uuid(),
        ]);
        $windows = [];
        $items = [];
        foreach ($windowSpecs as $index => $spec) {
            // Non-overlapping windows: Postgres enforces the
            // pricing-window overlap trigger (SQLite has no
            // equivalent), and reReserveOrder does not depend on
            // the windows' dates.
            $window = PricingWindow::factory()->create(array_merge([
                'event_id' => $event->id, 'ticket_category_id' => $tier->id,
                'quantity_limit' => 10, 'quantity_sold' => 0,
                'start_date_time' => now()->addDays($index)->subHour(),
                'end_date_time' => now()->addDays($index)->addHours(3),
            ], $spec));
            $windows[] = $window;
            $items[] = $order->items()->create([
                'ticket_tier_id' => $tier->id, 'quantity' => 2,
                'unit_price' => 1000, 'pricing_window_id' => $window->id,
                'pricing_window_reserved' => false, 'inventory_reserved' => false,
            ]);
        }

        return [$order, $windows, $items];
    }

    public function test_99_in_flight_claim_fails_closed_without_incrementing(): void
    {
        [$order, $windows, $items] = $this->pricingOrderWithItems([[]]);
        // Another run owns the claim and has not settled.
        DB::table('order_items')->where('id', $items[0]->id)->update([
            'pricing_window_reserved' => true,
            'pricing_window_claim_token' => (string) Str::uuid(),
        ]);

        $pricing = app(EffectivePricingService::class);
        $this->assertFalse($pricing->reReserveOrder($order));
        $this->assertSame(0, (int) $windows[0]->fresh()->quantity_sold);
    }

    public function test_99_compensation_releases_only_own_holds(): void
    {
        // Second window exhausted: first hold must be compensated.
        [$order, $windows, $items] = $this->pricingOrderWithItems([
            [],
            ['quantity_limit' => 2, 'quantity_sold' => 2],
        ]);

        $pricing = app(EffectivePricingService::class);
        $this->assertFalse($pricing->reReserveOrder($order));
        $this->assertSame(0, (int) $windows[0]->fresh()->quantity_sold);
        $this->assertSame(2, (int) $windows[1]->fresh()->quantity_sold);
        foreach ($items as $item) {
            $fresh = $item->fresh();
            $this->assertFalse((bool) $fresh->pricing_window_reserved);
            $this->assertNull($fresh->pricing_window_claim_token);
        }

        // Settled hold owned by another run: success, no recount.
        [$order2, $windows2, $items2] = $this->pricingOrderWithItems([
            ['quantity_sold' => 2],
        ]);
        DB::table('order_items')->where('id', $items2[0]->id)
            ->update(['pricing_window_reserved' => true]);
        $this->assertTrue($pricing->reReserveOrder($order2));
        $this->assertSame(2, (int) $windows2[0]->fresh()->quantity_sold);
    }

    // ---- #101 tier restore conditional write -------------------------

    public function test_101_compensation_keeps_concurrent_edit_and_restores_rest(): void
    {
        $event = Event::factory()->create(['status' => 'published']);
        $tierA = TicketTier::factory()->create([
            'event_id' => $event->id, 'name' => 'GA', 'price' => 1000,
            'quantity' => 100, 'sold_count' => 5, 'status' => 'published',
        ]);
        $tierB = TicketTier::factory()->create([
            'event_id' => $event->id, 'name' => 'VIP', 'price' => 2000,
            'quantity' => 100, 'sold_count' => 0, 'status' => 'published',
        ]);

        $fired = false;
        TicketTier::updated(function (TicketTier $tier) use ($tierA, &$fired) {
            if (! $fired && $tier->id === $tierA->id) {
                $fired = true;
                // Concurrent editor renames; concurrent checkout sells.
                DB::table('ticket_tiers')->where('id', $tierA->id)
                    ->update(['name' => 'Concurrent name']);
                DB::table('ticket_tiers')->where('id', $tierA->id)
                    ->increment('sold_count', 3);
            }
        });

        try {
            app(TicketTierService::class)->syncTiers($event->id, [
                ['id' => $tierA->id, 'name' => 'GA renamed', 'price' => 1500, 'quantity' => 100],
                ['id' => $tierB->id, 'name' => 'VIP', 'price' => 2000, 'quantity' => 100,
                    'early_bird_price' => 2500,
                    'early_bird_end_date' => now()->addDay()->toIso8601String()],
            ]);
            $this->fail('sync should have thrown');
        } catch (\Illuminate\Validation\ValidationException) {
            // expected
        }

        $freshA = $tierA->fresh();
        $this->assertSame('Concurrent name', $freshA->name,
            'conditional write must not overwrite the concurrent rename');
        $this->assertSame(8, (int) $freshA->sold_count);
        $this->assertSame(1000.0, (float) $freshA->price,
            'unchanged fields are still restored per-field');
    }
}

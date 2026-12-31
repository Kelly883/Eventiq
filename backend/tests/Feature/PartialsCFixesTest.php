<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Inventory\Models\TicketInventory;
use App\Features\Payouts\Jobs\GenerateSettlementForOrganizerJob;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Payouts\Models\PayoutCalculationItem;
use App\Features\Payouts\Models\SettlementConsumption;
use App\Features\Payouts\Services\SettlementService;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Queue;
use Symfony\Component\HttpFoundation\StreamedResponse;
use Tests\TestCase;

/**
 * Regression tests for the partial-fix residuals closed in
 * Eventiq-partials-c: audit #36 (cart extra keys), #46 (calendar
 * inventory aggregate scope), #49 (offline tombstone scan bound),
 * #59 (settlement generation ids / synchronous generate-for-all),
 * #63 (refund aggregates / CSV memory).
 */
class PartialsCFixesTest extends TestCase
{
    use RefreshDatabase;

    private function user(string $role = 'attendee'): User
    {
        $r = Role::firstOrCreate(['name' => $role], ['description' => $role]);
        $user = User::factory()->create(['role' => $role, 'role_id' => $r->id]);
        $user->roles()->syncWithoutDetaching([$r->id]);

        return $user;
    }

    private function organizerUser(): array
    {
        $user = $this->user('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $user->id, 'userId' => $user->id,
        ]);

        return [$user, $organizer];
    }

    // #36: unvalidated extra keys must not be stored/echoed.
    public function test_36_cart_update_strips_oversized_extra_keys(): void
    {
        $user = User::factory()->create();
        $response = $this->actingAs($user, 'sanctum')->putJson('/api/cart', [
            'cart' => [[
                'ticketTierId' => 7,
                'event_id' => 3,
                'quantity' => 2,
                'eventTitle' => 'Show',
                'eventTimezone' => 'Africa/Lagos',
                'junk' => str_repeat('x', 20000),
                'nested' => ['deep' => ['blob' => str_repeat('y', 20000)]],
            ]],
        ])->assertOk();

        $item = $response->json('data.0');
        $this->assertSame(7, $item['ticketTierId']);
        $this->assertSame('Africa/Lagos', $item['eventTimezone']);
        $this->assertArrayNotHasKey('junk', $item);
        $this->assertArrayNotHasKey('nested', $item);
        $this->assertLessThan(1000, strlen($response->getContent()));
    }

    // #46: calendar aggregates are scoped to visible in-range events.
    public function test_46_calendar_inventory_aggregate_is_scoped(): void
    {
        $day = now()->addDays(5)->startOfDay();
        $visible = Event::factory()->create([
            'status' => 'published', 'is_public' => true,
            'start_datetime' => $day->copy()->addHours(10),
            'end_datetime' => $day->copy()->addHours(12),
            'capacity' => 100,
        ]);
        TicketInventory::factory()->create([
            'event_id' => $visible->id, 'total_allocated' => 100, 'total_sold' => 10,
        ]);
        TicketTier::factory()->create(['event_id' => $visible->id, 'price' => 100]);
        // Out-of-scope inventory that must not be grouped in.
        $draft = Event::factory()->create([
            'status' => 'draft', 'is_public' => true,
            'start_datetime' => $day->copy()->addHours(10),
            'end_datetime' => $day->copy()->addHours(12),
        ]);
        TicketInventory::factory()->create([
            'event_id' => $draft->id, 'total_allocated' => 10000, 'total_sold' => 0,
        ]);

        $date = $day->toDateString();
        DB::enableQueryLog();
        $response = $this->getJson(
            "/api/events/public/calendar/range?start_date={$date}&end_date={$date}&timezone=UTC&min_price=1"
        )->assertOk();
        $inventoryQueries = collect(DB::getQueryLog())
            ->pluck('query')
            ->filter(fn ($q) => str_contains($q, 'ticket_inventory'));
        DB::disableQueryLog();

        $this->assertNotEmpty($inventoryQueries);
        foreach ($inventoryQueries as $query) {
            // Every inventory aggregate joins/exists-scopes to events.
            $this->assertMatchesRegularExpression('/inv_events|scope_events/', $query);
        }
        $summary = collect($response->json('data.summary'))->firstWhere('event_date', $date);
        $this->assertNotNull($summary);
        $this->assertSame(90, $summary['tickets_available']);
    }

    // #49: suppressed-tombstone scan is bounded per request and
    // paging still reaches the real deletion behind them.
    public function test_49_tombstone_scan_is_bounded_and_pages_on(): void
    {
        [$user, $organizer] = $this->organizerUser();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addHours(2), 'end_datetime' => now()->addHours(5),
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);
        $template = Ticket::factory()->create([
            'event_id' => $event->id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
        ]);
        $templateRow = DB::table('tickets')->where('id', $template->id)->first();

        $uuid = fn (int $i) => sprintf('00000000-0000-4000-8000-%012d', $i);
        $ticketRows = [];
        $tombstoneRows = [];
        for ($i = 1; $i <= 120; $i++) {
            $row = (array) $templateRow;
            $row['id'] = $uuid($i);
            $row['ticket_id'] = 'TKT-PARTIAL-'.$i;
            $row['status'] = 'valid';
            $row['updated_at'] = now()->toDateTimeString();
            $ticketRows[] = $row;
            // Suppressed transfer tombstone: replacement still valid
            // for the same organizer, updated after the tombstone.
            $tombstoneRows[] = [
                'ticket_id' => $uuid($i), 'event_id' => $event->id,
                'organizer_user_id' => (string) $user->id, 'reason' => 'transfer',
                'deleted_at' => now()->subHour()->toDateTimeString(),
                'created_at' => now()->subHour()->toDateTimeString(),
            ];
        }
        $realDeletedId = $uuid(121);
        $tombstoneRows[] = [
            'ticket_id' => $realDeletedId, 'event_id' => $event->id,
            'organizer_user_id' => (string) $user->id, 'reason' => 'deleted',
            'deleted_at' => now()->subHour()->toDateTimeString(),
            'created_at' => now()->subHour()->toDateTimeString(),
        ];
        foreach (array_chunk($ticketRows, 50) as $chunk) {
            DB::table('tickets')->insert($chunk);
        }
        DB::table('offline_ticket_tombstones')->insert($tombstoneRows);

        $token = strtolower(bin2hex(random_bytes(32)));
        $device = $this->actingAs($user, 'sanctum')->postJson('/api/notifications/device-tokens', [
            'token' => $token, 'provider' => 'offline', 'device_type' => 'web',
            'offline_enabled' => true,
        ])->assertCreated();
        $headers = ['X-Device-Token' => $token, 'X-Device-Secret' => $device->json('data.deviceSecret')];

        $first = $this->actingAs($user, 'sanctum')
            ->getJson('/api/offline-sync/tickets?per_page=10', $headers)->assertOk();
        // Scan bound (100) stopped before the real deletion at 121:
        // it is NOT in the first page, but overflow is signalled.
        $this->assertNotContains($realDeletedId, $first->json('data.deletedTicketIds'));
        $this->assertTrue($first->json('data.deletedHasMore'));
        $this->assertTrue($first->json('data.hasMore'));

        $seen = $first->json('data.deletedTicketIds');
        $cursor = $first->json('data.nextCursor');
        for ($page = 0; $page < 15 && $cursor && ! in_array($realDeletedId, $seen, true); $page++) {
            $next = $this->actingAs($user, 'sanctum')
                ->getJson('/api/offline-sync/tickets?per_page=10&cursor='.$cursor, $headers)->assertOk();
            $seen = array_merge($seen, $next->json('data.deletedTicketIds'));
            $cursor = $next->json('data.hasMore') ? $next->json('data.nextCursor') : null;
        }
        $this->assertContains($realDeletedId, $seen);
    }

    // #59: generate-for-all queues per-organizer jobs (202), carrying
    // maker attribution, instead of running synchronously.
    public function test_59_generate_for_all_queues_jobs(): void
    {
        Queue::fake();
        $this->organizerUser();
        $this->organizerUser();
        $admin = $this->user('admin');

        $response = $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/settlements/generate', [])
            ->assertStatus(202)
            ->assertJsonPath('queued', true);

        $this->assertGreaterThanOrEqual(2, $response->json('queued_count'));
        Queue::assertPushed(GenerateSettlementForOrganizerJob::class, $response->json('queued_count'));
        Queue::assertPushed(GenerateSettlementForOrganizerJob::class,
            fn ($job) => $job->calculatedByUserId === (string) $admin->id
                || $job->calculatedByUserId === $admin->id);
    }

    // #59: gateway deductions scope to settled orders via SQL EXISTS,
    // with no settled-id list; settledIds refuses platform-wide use.
    public function test_59_gateway_deductions_include_settled_orders_via_exists(): void
    {
        [, $organizer] = $this->organizerUser();
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $order = Order::factory()->create([
            'event_id' => $event->id, 'status' => 'completed', 'currency' => 'NGN',
        ]);
        DB::table('payments')->insert([
            'id' => (string) \Illuminate\Support\Str::uuid(),
            'order_id' => $order->id,
            'amount' => 10000, 'currency' => 'NGN',
            'status' => 'charged_back', 'refunded_amount' => 10000, 'gateway' => 'paystack',
            'created_at' => now(), 'updated_at' => now(),
        ]);
        SettlementConsumption::create([
            'payout_id' => (string) \Illuminate\Support\Str::uuid(),
            'organizer_id' => $organizer->id, 'kind' => 'order',
            'order_id' => (string) $order->id, 'amount' => 10000, 'currency' => 'NGN',
        ]);

        $svc = app(SettlementService::class);
        $baseline = now()->subDay();
        $periodEnd = now()->addDay();

        $without = $svc->gatewayDeductions($organizer, $baseline, $periodEnd, null, []);
        $this->assertSame([], $without);

        $with = $svc->gatewayDeductions(
            $organizer, $baseline, $periodEnd, null, [], includeSettledOrders: true
        );
        $this->assertCount(1, $with);
        $this->assertSame('chargeback', $with[0]['kind']);
        $this->assertSame((string) $order->id, $with[0]['order_id']);

        $this->expectException(\InvalidArgumentException::class);
        $svc->settledIds('order_id', 'order');
    }

    // CI967 (Postgres-only): payout_calculation_items.order_id /
    // refund_request_id are uuid on Postgres, so comparing them to
    // CAST(outer AS TEXT) raised SQLSTATE 42883 (uuid = text) while
    // SQLite tolerated it. Legacy-item settled exclusion and the
    // gateway-deductions settled EXISTS must work on both drivers.
    public function test_59_legacy_calculation_items_exclude_settled_on_any_driver(): void
    {
        [, $organizer] = $this->organizerUser();
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $settledOrder = Order::factory()->create([
            'event_id' => $event->id, 'status' => 'completed', 'currency' => 'NGN',
        ]);
        $openOrder = Order::factory()->create([
            'event_id' => $event->id, 'status' => 'completed', 'currency' => 'NGN',
        ]);
        $settledRefund = RefundRequest::factory()->create(['status' => 'completed']);
        $openRefund = RefundRequest::factory()->create(['status' => 'completed']);

        $payout = Payout::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'calculated',
        ]);
        $calculation = PayoutCalculation::factory()->create([
            'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
        ]);
        PayoutCalculationItem::factory()->create([
            'payout_calculation_id' => $calculation->id,
            'event_id' => $event->id,
            'order_id' => $settledOrder->id,
            'refund_request_id' => null,
        ]);
        PayoutCalculationItem::factory()->create([
            'payout_calculation_id' => $calculation->id,
            'event_id' => $event->id,
            'order_id' => null,
            'refund_request_id' => $settledRefund->id,
        ]);
        DB::table('payments')->insert([
            'id' => (string) \Illuminate\Support\Str::uuid(),
            'order_id' => $settledOrder->id,
            'amount' => 10000, 'currency' => 'NGN',
            'status' => 'charged_back', 'refunded_amount' => 10000, 'gateway' => 'paystack',
            'created_at' => now(), 'updated_at' => now(),
        ]);

        $svc = app(SettlementService::class);

        $ordersQuery = DB::table('orders')->where('orders.event_id', $event->id);
        $svc->excludeSettled($ordersQuery, 'orders.id', 'order', 'order_id');
        $this->assertSame(
            [(string) $openOrder->id],
            $ordersQuery->pluck('orders.id')->map(fn ($id) => (string) $id)->all()
        );

        $refundsQuery = DB::table('refund_requests')
            ->whereIn('refund_requests.id', [$settledRefund->id, $openRefund->id]);
        $svc->excludeSettled($refundsQuery, 'refund_requests.id', 'refund', 'refund_request_id');
        $this->assertSame(
            [(string) $openRefund->id],
            $refundsQuery->pluck('refund_requests.id')->map(fn ($id) => (string) $id)->all()
        );

        // Settled only via the legacy item (no consumption row):
        // the gateway EXISTS must still match it.
        $with = $svc->gatewayDeductions(
            $organizer, now()->subDay(), now()->addDay(), null, [], includeSettledOrders: true
        );
        $this->assertCount(1, $with);
        $this->assertSame((string) $settledOrder->id, $with[0]['order_id']);
    }

    // #63: summary aggregates correct from the single grouped query;
    // CSV export is a streamed response, audited with row count.
    public function test_63_refund_summary_and_streamed_export(): void
    {
        $admin = $this->user('admin');
        RefundRequest::factory()->create([
            'status' => 'pending', 'refund_amount' => 100, 'refund_method' => 'alternative_payment_method',
        ]);
        RefundRequest::factory()->create([
            'status' => 'pending', 'refund_amount' => 250, 'refund_method' => 'alternative_payment_method',
        ]);
        RefundRequest::factory()->create([
            'status' => 'completed', 'refund_amount' => 500, 'refund_method' => 'original_payment_method',
            'created_at' => now()->subDays(4), 'completed_at' => now()->subDays(2),
        ]);
        RefundRequest::factory()->create([
            'status' => 'completed', 'refund_amount' => 700, 'refund_method' => 'alternative_payment_method',
            'created_at' => now()->subDays(6), 'completed_at' => now()->subDays(2),
        ]);
        RefundRequest::factory()->create([
            'status' => 'rejected', 'refund_amount' => 50, 'refund_method' => 'alternative_payment_method',
        ]);

        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/refunds')
            ->assertOk()
            ->assertJsonPath('summary.pending_count', 2)
            ->assertJsonPath('summary.pending_amount', '350.00')
            ->assertJsonPath('summary.failed_count', 0)
            ->assertJsonPath('summary.avg_processing_days', 3)
            ->assertJsonPath('summary.by_status.completed', 2)
            ->assertJsonPath('summary.by_method.alternative_payment_method', 4)
            ->assertJsonPath('summary.by_method.original_payment_method', 1);

        $export = $this->actingAs($admin, 'sanctum')->get('/api/admin/refunds/export');
        $export->assertOk();
        $this->assertInstanceOf(StreamedResponse::class, $export->baseResponse);
        $csv = $export->streamedContent();
        $this->assertStringStartsWith('reference,ticket_id,event_id,buyer_email', $csv);
        $this->assertSame(6, substr_count(trim($csv), "\n") + 1); // header + 5 rows
        $this->assertDatabaseHas('audit_logs', ['action' => 'refund.export']);
    }
}

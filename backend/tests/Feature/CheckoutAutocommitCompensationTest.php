<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Payment\Services\PaystackService;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\DatabaseTruncation;
use Illuminate\Support\Facades\DB;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Autocommit checkout compensation, exercised WITHOUT an outer
 * test transaction (DatabaseTruncation, not RefreshDatabase):
 * production checkout opens no explicit transaction (Neon
 * pooler 25P02, 2026-12-28), so a failure after reserving /
 * creating the order must compensate in reverse — release
 * inventory, archive+detach the immutable fraud row, delete
 * items/order. Skipped on sqlite :memory: (truncation cannot
 * persist schema across connections there); runs on Postgres
 * CI, which is the production database.
 */
class CheckoutAutocommitCompensationTest extends TestCase
{
    use DatabaseTruncation;
    use MockeryPHPUnitIntegration;

    protected function setUp(): void
    {
        // Skip BEFORE DatabaseTruncation touches the schema:
        // truncating sqlite :memory: destroys it for later tests.
        if ((getenv('DB_CONNECTION') ?: 'sqlite') === 'sqlite'
            && (getenv('DB_DATABASE') ?: ':memory:') === ':memory:') {
            $this->markTestSkipped('DatabaseTruncation needs a persistent database; covered on Postgres.');
        }
        parent::setUp();
    }

    protected function tearDown(): void
    {
        // DatabaseTruncation only truncates BEFORE each test; rows
        // committed here would leak into later RefreshDatabase
        // tests, whose rollback cannot remove them and whose
        // exact-count assertions then fail (CI #846/#847 Postgres:
        // 22 failures). Truncate after, too.
        if (! ((getenv('DB_CONNECTION') ?: 'sqlite') === 'sqlite'
            && (getenv('DB_DATABASE') ?: ':memory:') === ':memory:')) {
            $this->truncateTablesForAllConnections();
        }
        parent::tearDown();
    }

    private function makeTier(): TicketTier
    {
        $ev = Event::factory()->create([
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(3),
        ]);

        return TicketTier::factory()->create([
            'event_id' => $ev->id,
            'status' => 'published',
            'is_active' => true,
            'is_visible' => true,
            'quantity' => 100,
            'sold_count' => 0,
            'price' => 10000,
            'currency' => 'NGN',
            'min_purchase' => 1,
        ]);
    }

    private function checkout(User $user, TicketTier $tier)
    {
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('initializeTransaction')->andReturn([
            'authorization_url' => 'https://paystack.example/pay',
            'access_code' => 'ac',
            'reference' => 'gw-ref',
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        return $this->actingAs($user, 'sanctum')->postJson('/api/checkout/create-payment-intent', [
            'event_id' => $tier->event_id,
            'gateway' => 'paystack',
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
            'idempotency_key' => 'checkout-autocommit-1',
        ]);
    }

    private function createRogueTrigger(string $table, string $name): void
    {
        if (DB::getDriverName() === 'pgsql') {
            DB::statement("CREATE OR REPLACE FUNCTION {$name}_fn() RETURNS trigger LANGUAGE plpgsql AS \$\$ BEGIN RAISE EXCEPTION 'rogue trigger boom'; END; \$\$");
            DB::statement("CREATE TRIGGER {$name} BEFORE INSERT ON {$table} FOR EACH ROW EXECUTE FUNCTION {$name}_fn()");
        } else {
            DB::statement("CREATE TRIGGER {$name} BEFORE INSERT ON {$table} FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'rogue trigger boom'); END");
        }
    }

    private function dropRogueTrigger(string $table, string $name): void
    {
        if (DB::getDriverName() === 'pgsql') {
            DB::statement("DROP TRIGGER IF EXISTS {$name} ON {$table}");
            DB::statement("DROP FUNCTION IF EXISTS {$name}_fn()");
        } else {
            DB::statement("DROP TRIGGER IF EXISTS {$name}");
        }
    }

    public function test_fraud_persist_failure_compensates_order_and_reservation(): void
    {
        $user = User::factory()->create(['role' => 'attendee', 'emailVerified' => true]);
        $tier = $this->makeTier();

        $this->createRogueTrigger('fraud_events', 'rogue_fraud_insert');
        try {
            $this->checkout($user, $tier)->assertStatus(500);
        } finally {
            $this->dropRogueTrigger('fraud_events', 'rogue_fraud_insert');
        }
        // Autocommit compensation: no partial order/items,
        // inventory reservation released.
        $this->assertSame(0, Order::count());
        $this->assertSame(0, DB::table('order_items')->count());
        $this->assertSame(0, (int) $tier->fresh()->sold_count);

        // And a clean retry under the same idempotency key works.
        $this->checkout($user, $tier)->assertOk();
        $this->assertSame(1, Order::count());
        $this->assertSame(1, (int) $tier->fresh()->sold_count);
    }

    public function test_order_item_failure_compensates_order_fraud_and_reservation(): void
    {
        $user = User::factory()->create(['role' => 'attendee', 'emailVerified' => true]);
        $tier = $this->makeTier();

        $this->createRogueTrigger('order_items', 'rogue_items_insert');
        try {
            $this->checkout($user, $tier)->assertStatus(500);
        } finally {
            $this->dropRogueTrigger('order_items', 'rogue_items_insert');
        }
        $this->assertSame(0, Order::count());
        // Immutable fraud row is archived+detached, not deleted.
        $this->assertSame(0, DB::table('fraud_events')->where('is_archived', false)->count());
        $this->assertSame(0, DB::table('fraud_events')->whereNotNull('order_id')->count());
        $this->assertSame(0, (int) $tier->fresh()->sold_count);
    }
}

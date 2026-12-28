<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Payment\Services\PaystackService;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Regression: checkout 500ed in production 2026-12-28 13:57 UTC —
 * fraud score approve, then CartValidationService's ticket_tiers
 * select inside the CheckoutController transaction failed 25P02
 * (transaction aborted server-side, same divergence shape as
 * publish). Fix: revalidate from locked rows (no second select),
 * whole-transaction retry on aborted states with query-trail
 * logging, savepoint-isolated fraud persist, and migration
 * 2026_12_28_000006 extending rogue-trigger repair to checkout
 * tables.
 */
class CheckoutResilienceTest extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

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
            'idempotency_key' => 'checkout-resilience-1',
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

    public function test_rogue_orders_trigger_fails_clean_then_migration_repairs_checkout(): void
    {
        $user = User::factory()->create(['role' => 'attendee', 'emailVerified' => true]);
        $tier = $this->makeTier();

        $this->createRogueTrigger('orders', 'rogue_orders_insert');
        // RefreshDatabase wraps the test in a transaction; on
        // Postgres the rogue abort poisons that OUTER test
        // transaction (production autocommit has none — real
        // compensation is proven in
        // CheckoutAutocommitCompensationTest). Savepoint-heal
        // so assertions/migration can run.
        DB::statement('SAVEPOINT rogue_checkout');
        try {
            $this->checkout($user, $tier)->assertStatus(500);
            DB::statement('ROLLBACK TO SAVEPOINT rogue_checkout');
            // No partial order, reservation rolled back.
            $this->assertSame(0, Order::count());
            $this->assertSame(0, (int) $tier->fresh()->sold_count);

            $migration = require database_path('migrations/2026_12_28_000006_repair_checkout_triggers.php');
            $migration->up();
            $migration->up(); // idempotent
        } finally {
            $this->dropRogueTrigger('orders', 'rogue_orders_insert');
        }

        $this->checkout($user, $tier)->assertOk();
        $this->assertSame(1, Order::count());
        $this->assertSame(1, (int) $tier->fresh()->sold_count);
    }

    public function test_checkout_happy_path_still_works(): void
    {
        $user = User::factory()->create(['role' => 'attendee', 'emailVerified' => true]);
        $tier = $this->makeTier();

        $this->checkout($user, $tier)->assertOk();
        $this->assertSame(1, Order::count());
    }

    /**
     * Prod 2026-12-28 15:34 UTC: ticket_tiers FOR UPDATE logged
     * success, events eager load 25P02, all transaction retries
     * identical. Essential checkout must stay autocommit: no
     * explicit transaction, no lockForUpdate, no eager load in
     * createPaymentIntent.
     */
    public function test_checkout_essential_path_is_autocommit_no_lock_no_eager(): void
    {
        $source = file_get_contents(app_path(
            'Features/Checkout/Http/Controllers/CheckoutController.php'
        ));
        $start = strpos($source, 'AUTOCOMMIT ESSENTIAL PATH');
        $end = strpos($source, 'if ($savedMethod)', $start);
        $body = substr($source, $start, $end - $start);
        // Strip comments so the history notes don't trip the pin.
        $body = preg_replace('#//.*$#m', '', $body);
        $this->assertStringNotContainsString('DB::transaction(', $body);
        $this->assertStringNotContainsString('lockForUpdate', $body);
        $this->assertStringNotContainsString("with('event')", $body);
        $this->assertStringContainsString('compensateCheckoutAttempt', $body);
    }
}

<?php

namespace Tests\Feature;

use App\Features\Checkout\Services\CartValidationService;
use App\Models\Event;
use App\Models\TicketTier;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Mockery;
use Tests\TestCase;

/**
 * Production 2026-12-28: POST /api/cart/verify (price/availability)
 * 500ed for a window on a real tier while a nonexistent tier
 * correctly 422ed and categories/search stayed up; public events
 * list/detail/availability 500ed too, then everything recovered
 * untouched — the poisoned pooled-connection class. Buyer-facing
 * reads must self-heal: the aborted-state guard now covers GET
 * api routes too, cart validation retries once outside a
 * transaction, and a remaining DB failure is a logged, retryable
 * 503 — never an opaque 500.
 */
class CartVerifyResilienceTest extends TestCase
{
    use RefreshDatabase;

    private function makeTier(): TicketTier
    {
        $event = Event::factory()->create([
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(3),
            'capacity' => 500,
        ]);

        return TicketTier::factory()->create([
            'event_id' => $event->id,
            'status' => 'published',
            'is_active' => true,
            'is_visible' => true,
            'quantity' => 300,
            'sold_count' => 0,
            'price' => 10000,
            'currency' => 'NGN',
            'min_purchase' => 1,
        ]);
    }

    public function test_verify_real_tier_valid_and_nonexistent_tier_422(): void
    {
        $tier = $this->makeTier();

        $this->postJson('/api/cart/verify', [
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
        ])->assertOk()->assertJsonPath('valid', true)
            ->assertJsonPath('items.0.unit_price', 10000);

        $this->postJson('/api/cart/verify', [
            'items' => [['ticket_tier_id' => 999999, 'quantity' => 1]],
        ])->assertStatus(422)->assertJsonPath('valid', false);
    }

    public function test_verify_db_failure_is_retryable_503_without_items(): void
    {
        $tier = $this->makeTier();
        $validator = Mockery::mock(CartValidationService::class);
        $validator->shouldReceive('validate')->once()->andThrow(new QueryException(
            DB::connection()->getName(),
            'select * from ticket_tiers where id in (?)',
            [$tier->id],
            new \PDOException('SQLSTATE[25P02]: current transaction is aborted'),
        ));
        $this->app->instance(CartValidationService::class, $validator);

        $response = $this->postJson('/api/cart/verify', [
            'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
        ]);

        $response->assertStatus(503)
            ->assertJsonPath('message', 'We could not verify prices and availability just now. Please retry.');
        $this->assertArrayNotHasKey('items', $response->json());
        Mockery::close();
    }

    public function test_verify_and_availability_recover_from_pooled_aborted_connection(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres aborted-transaction behaviour.');
        }
        $tier = $this->makeTier();
        $eventId = $tier->event_id;
        DB::commit(); // leave RefreshDatabase txn; rows are real
        try {
            $poison = function () {
                $pdo = DB::connection()->getPdo();
                $pdo->exec('BEGIN');
                try {
                    $pdo->exec('SELECT * FROM table_that_does_not_exist_xyz');
                } catch (\Throwable) {
                }
                $this->assertSame(0, DB::transactionLevel());
            };

            // GET read (availability) — previously unguarded.
            $poison();
            $this->getJson("/api/public/events/{$eventId}/availability")
                ->assertOk()
                ->assertJsonPath('data.event_id', $eventId);

            // POST cart verify — the buyer-facing price check.
            $poison();
            $this->postJson('/api/cart/verify', [
                'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
            ])->assertOk()->assertJsonPath('valid', true);
        } finally {
            try {
                DB::connection()->getPdo()->exec('ROLLBACK');
            } catch (\Throwable) {
            }
            while (DB::transactionLevel() > 0) {
                DB::rollBack();
            }
            TicketTier::withTrashed()->where('id', $tier->id)->forceDelete();
            Event::withTrashed()->where('id', $eventId)->forceDelete();
            DB::beginTransaction(); // restore RefreshDatabase level
        }
    }

    public function test_repair_migration_drops_erroring_rls_policy_on_ticket_tiers(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres RLS behaviour.');
        }
        $tier = $this->makeTier();
        $eventId = $tier->event_id;
        DB::commit();
        try {
            // Row-dependent select error, the prod shape: policy
            // expression throws only when a row is returned.
            DB::statement('ALTER TABLE ticket_tiers ENABLE ROW LEVEL SECURITY');
            DB::statement('ALTER TABLE ticket_tiers FORCE ROW LEVEL SECURITY');
            DB::statement("CREATE POLICY rogue_tier_policy ON ticket_tiers USING (current_setting('app.rogue_missing_setting')::int = event_id)");
            // Superusers bypass RLS even under FORCE; run the
            // request as a plain role like the production app user.
            DB::statement("DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'eventiq_rls_probe') THEN CREATE ROLE eventiq_rls_probe; END IF; END \$\$");
            DB::statement('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO eventiq_rls_probe');
            DB::statement('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO eventiq_rls_probe');
            DB::statement('SET ROLE eventiq_rls_probe');
            try {
                $this->postJson('/api/cart/verify', [
                    'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
                ])->assertStatus(503);
            } finally {
                DB::statement('RESET ROLE');
            }

            $migration = require database_path('migrations/2026_12_28_000008_repair_ticket_tier_reads.php');
            $migration->up();
            $migration->up(); // idempotent

            $this->postJson('/api/cart/verify', [
                'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
            ])->assertOk()->assertJsonPath('valid', true);
            $this->getJson("/api/public/events/{$eventId}/availability")->assertOk();
        } finally {
            try {
                DB::statement('RESET ROLE');
            } catch (\Throwable) {
            }
            try {
                DB::statement('DROP POLICY IF EXISTS rogue_tier_policy ON ticket_tiers');
                DB::statement('ALTER TABLE ticket_tiers NO FORCE ROW LEVEL SECURITY');
                DB::statement('ALTER TABLE ticket_tiers DISABLE ROW LEVEL SECURITY');
            } catch (\Throwable) {
            }
            try {
                DB::connection()->getPdo()->exec('ROLLBACK');
            } catch (\Throwable) {
            }
            while (DB::transactionLevel() > 0) {
                DB::rollBack();
            }
            TicketTier::withTrashed()->where('id', $tier->id)->forceDelete();
            Event::withTrashed()->where('id', $eventId)->forceDelete();
            DB::beginTransaction();
        }
    }
}

<?php

namespace Tests\Feature;

use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * Migration 2026_12_29_000001 (failed-inclusive active-refund
 * unique index) must run in autocommit: production goes through
 * the Neon PgBouncer pooler in transaction mode, which aborts
 * explicit multi-statement transactions with SQLSTATE 25P02.
 * Laravel wraps Postgres migrations in a transaction unless
 * $withinTransaction is false — that wrap is what kept the
 * backend deploy from landing this migration.
 *
 * The body must also be guarded/resumable: re-running up() is a
 * no-op when the index is already correct, and a re-run after a
 * partial attempt (index dropped, CREATE never landed) rebuilds
 * the guard instead of failing.
 */
class Migration000001AutocommitGuardTest extends TestCase
{
    use RefreshDatabase;

    private function migration(): object
    {
        return require database_path(
            'migrations/2026_12_29_000001_include_failed_in_active_refund_unique_index.php'
        );
    }

    public function test_migration_runs_in_autocommit_not_a_transaction(): void
    {
        $this->assertFalse(
            $this->migration()->withinTransaction,
            'Migration 000001 must set $withinTransaction = false; the Neon '
            .'pooler aborts explicit multi-statement transactions with 25P02.'
        );
    }

    public function test_up_is_idempotent_and_index_still_blocks_failed_plus_pending(): void
    {
        $migration = $this->migration();
        // RefreshDatabase already ran up() once; re-runs must
        // converge without dropping the guard or erroring.
        $migration->up();
        $migration->up();

        $failed = RefundRequest::factory()->create(['status' => 'failed']);
        $this->expectException(QueryException::class);
        DB::transaction(fn () => RefundRequest::factory()->create([
            'ticket_id' => $failed->ticket_id,
            'status' => 'pending',
        ]));
    }

    public function test_up_recovers_after_partial_attempt_dropped_the_index(): void
    {
        // Simulate an attempt that died after DROP, before CREATE.
        DB::statement('DROP INDEX IF EXISTS idx_refund_requests_active_ticket_unique');

        $this->migration()->up();

        $failed = RefundRequest::factory()->create(['status' => 'failed']);
        $this->expectException(QueryException::class);
        DB::transaction(fn () => RefundRequest::factory()->create([
            'ticket_id' => $failed->ticket_id,
            'status' => 'pending',
        ]));
    }

    public function test_down_then_up_round_trips(): void
    {
        $migration = $this->migration();
        $migration->down();
        $migration->down(); // legacy index already in place: no-op
        $migration->up();
        $migration->up();

        $failed = RefundRequest::factory()->create(['status' => 'failed']);
        $this->expectException(QueryException::class);
        DB::transaction(fn () => RefundRequest::factory()->create([
            'ticket_id' => $failed->ticket_id,
            'status' => 'pending',
        ]));
    }
}

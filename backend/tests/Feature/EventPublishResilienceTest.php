<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use App\Models\Webhook;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Regression: publish still 500ed in production 2026-12-28 ~06:05 EST
 * after the event-observer fix went live. Every write in the
 * store/publish path traced; schema-divergence variants reproduced
 * on Postgres 16 pre-fix (missing events.slug / ticket_tiers.currency
 * columns, legacy NOT NULL column, sequence lag, missing
 * webhook_delivery_logs with an active webhook). Non-essential
 * writes are savepoint/after-commit best-effort, essential writes
 * retry on unique violations, and migration 2026_12_28_000002
 * ensures the publish-path schema.
 */
class EventPublishResilienceTest extends TestCase
{
    use RefreshDatabase;

    private string $token;
    private Organizer $organizer;
    private User $user;

    protected function setUp(): void
    {
        parent::setUp();
        $user = User::factory()->create(['role' => 'organizer']);
        $this->user = $user;
        $this->organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $this->token = $user->createToken('test-token')->plainTextToken;
    }

    private function publish(string $title)
    {
        return $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', [
                'title' => $title,
                'description' => 'An open-air evening of live Afrobeats and highlife.',
                'category' => 'Concert',
                'start_datetime' => '2027-01-17 18:00:00',
                'end_datetime' => '2027-01-17 23:00:00',
                'venue_name' => 'Harbour Point Garden, Victoria Island',
                'venue_address' => 'Plot 4, Wilmot Point Road, Victoria Island, Lagos',
                'capacity' => 500,
                'is_public' => true,
                'status' => 'published',
                'ticket_tiers' => [
                    ['name' => 'Regular', 'price' => 10000, 'quantity' => 300],
                    ['name' => 'VIP', 'price' => 25000, 'quantity' => 100],
                    ['name' => 'Table for 5', 'price' => 100000, 'quantity' => 20],
                ],
            ]);
    }

    private function runPublishMigration(): void
    {
        $migration = require database_path('migrations/2026_12_28_000002_ensure_event_publish_schema.php');
        $migration->up();
    }

    public function test_publish_baseline_creates_event_and_tiers(): void
    {
        $this->publish('Baseline Concert')->assertStatus(201);
        $this->assertDatabaseHas('events', ['title' => 'Baseline Concert', 'category' => 'Concert']);
        $this->assertDatabaseCount('ticket_tiers', 3);
    }

    public function test_publish_survives_missing_audit_and_webhook_tables(): void
    {
        Schema::dropIfExists('audit_logs');
        Schema::dropIfExists('webhook_delivery_logs');
        Schema::dropIfExists('webhooks');

        $this->publish('No Bookkeeping Tables')->assertStatus(201);
        $this->assertDatabaseCount('ticket_tiers', 3);
    }

    public function test_publish_survives_missing_delivery_logs_with_active_webhook(): void
    {
        Webhook::create([
            'organizer_id' => $this->organizer->id,
            'url' => 'https://example.com/hook',
            'subscribed_events' => ['event.created'],
            'status' => 'active',
        ]);
        Schema::dropIfExists('webhook_delivery_logs');

        // Pre-fix: after-commit webhook dispatch threw -> 500 even
        // though the event had committed.
        $this->publish('Webhook Missing Logs')->assertStatus(201);
        $this->assertDatabaseHas('events', ['title' => 'Webhook Missing Logs']);
    }

    public function test_publish_slug_collision_with_soft_deleted_event(): void
    {
        $this->publish('Repeat Concert')->assertStatus(201);
        Event::where('title', 'Repeat Concert')->first()->delete();

        // Unique slug index covers the soft-deleted row; slug
        // generation must see it (withTrashed) or retry.
        $this->publish('Repeat Concert')->assertStatus(201);
        $this->assertSame(2, Event::withTrashed()->where('title', 'Repeat Concert')->count());
    }

    public function test_publish_sequence_lag_retries(): void
    {
        if (DB::getDriverName() !== 'pgsql') {
            $this->markTestSkipped('pgsql only');
        }
        $this->publish('Seq One')->assertStatus(201);
        $max = (int) DB::table('events')->max('id');
        DB::statement("SELECT setval(pg_get_serial_sequence('events','id'), {$max}, false)");

        $this->publish('Seq Two')->assertStatus(201);
        $this->assertDatabaseHas('events', ['title' => 'Seq Two']);
    }

    public function test_migration_restores_missing_publish_columns(): void
    {
        // SQLite refuses to drop indexed columns: drop indexes
        // on the columns being removed first (PG drops them
        // implicitly, so this is a no-op there).
        foreach (DB::getDriverName() === 'sqlite' ? ['events' => ['slug', 'category', 'is_public', 'version', 'user_id'], 'ticket_tiers' => ['currency', 'status', 'tier_order', 'benefits_description', 'max_per_customer', 'tier_image_url']] : [] as $table => $cols) {
            foreach (Schema::getIndexes($table) as $index) {
                if (array_intersect($index['columns'] ?? [], $cols) && ! ($index['primary'] ?? false)) {
                    try {
                        Schema::table($table, fn ($t) => $t->dropIndex($index['name']));
                    } catch (\Throwable) {
                        try {
                            Schema::table($table, fn ($t) => $t->dropUnique($index['name']));
                        } catch (\Throwable) {
                        }
                    }
                }
            }
        }
        try {
            DB::statement('DROP VIEW IF EXISTS calendar_event_availability_view');
        } catch (\Throwable) {
        }
        Schema::table('events', fn ($t) => $t->dropColumn(['slug', 'category', 'is_public', 'version', 'user_id']));
        Schema::table('ticket_tiers', fn ($t) => $t->dropColumn(['currency', 'status', 'tier_order', 'benefits_description', 'max_per_customer', 'tier_image_url']));

        $this->runPublishMigration();
        $this->runPublishMigration(); // idempotent

        foreach (['slug', 'category', 'is_public', 'version', 'user_id'] as $column) {
            $this->assertTrue(Schema::hasColumn('events', $column), "events.{$column}");
        }
        foreach (['currency', 'status', 'tier_order', 'benefits_description', 'max_per_customer', 'tier_image_url'] as $column) {
            $this->assertTrue(Schema::hasColumn('ticket_tiers', $column), "ticket_tiers.{$column}");
        }

        $this->publish('After Column Restore')->assertStatus(201);
        $this->assertDatabaseCount('ticket_tiers', 3);
    }

    public function test_migration_relaxes_legacy_not_null_and_resyncs_sequences(): void
    {
        if (DB::getDriverName() !== 'pgsql') {
            $this->markTestSkipped('pgsql only');
        }
        Schema::table('events', fn ($t) => $t->timestamp('start_date')->nullable());
        DB::statement('ALTER TABLE events ALTER COLUMN start_date SET NOT NULL');

        $this->publish('Before Legacy Fix')->assertStatus(500);

        $this->runPublishMigration();

        $this->publish('After Legacy Fix')->assertStatus(201);
        $this->assertDatabaseHas('events', ['title' => 'After Legacy Fix']);
    }

    public function test_migration_ensures_bookkeeping_tables(): void
    {
        Schema::dropIfExists('audit_logs');
        Schema::dropIfExists('webhook_delivery_logs');
        Schema::dropIfExists('webhooks');
        Schema::dropIfExists('jobs');

        $this->runPublishMigration();
        $this->runPublishMigration();

        foreach (['audit_logs', 'webhook_delivery_logs', 'webhooks', 'jobs'] as $table) {
            $this->assertTrue(Schema::hasTable($table), $table);
        }

        $this->publish('After Table Restore')->assertStatus(201);
        $this->assertGreaterThanOrEqual(1, DB::table('audit_logs')->count());
    }

    public function test_publish_retries_when_transaction_aborted_before_observer(): void
    {
        if (DB::getDriverName() !== 'pgsql') {
            $this->markTestSkipped('pgsql only');
        }
        // Primary shape from prod log 2026-12-28: transaction
        // already aborted before the observer savepoints could
        // establish (analytics+calendar 25P02, tiers insert 25P02).
        // Simulate a swallowed failing statement inside the store
        // transaction, before the event insert, once only.
        $attempts = 0;
        Event::creating(function () use (&$attempts) {
            $attempts++;
            if ($attempts === 1) {
                try {
                    DB::statement('SELECT * FROM table_that_does_not_exist_xyz');
                } catch (\Throwable) {
                    // Swallowed — poisons the transaction.
                }
            }
        });

        // Retry reconnects, which discards any outer test
        // transaction: commit fixtures first, clean up for real.
        DB::commit();
        try {
            $this->publish('Aborted Before Observer')->assertStatus(201);
            $this->assertGreaterThanOrEqual(2, $attempts);
            $this->assertDatabaseHas('events', ['title' => 'Aborted Before Observer']);
            $this->assertSame(3, DB::table('ticket_tiers')->count());
        } finally {
            $this->cleanupCommitted('Aborted Before Observer');
        }
    }

    private function cleanupCommitted(string $title): void
    {
        try {
            DB::connection()->getPdo()->exec('ROLLBACK');
        } catch (\Throwable) {
        }
        while (DB::transactionLevel() > 0) {
            DB::rollBack();
        }
        $eventIds = Event::withTrashed()->where('title', $title)->pluck('id');
        // Committed publish also leaked audit rows: audit-count
        // tests downstream assert exact totals.
        DB::table('audit_logs')
            ->where('user_id', $this->user->id)
            ->orWhereIn('target_id', $eventIds->map(fn ($id) => (string) $id))
            ->delete();
        DB::table('events_calendar_summary')->where('event_date', '2027-01-17')->delete();
        DB::table('ticket_tiers')->whereIn('event_id', $eventIds)->delete();
        DB::table('analytics_events_metrics')->whereIn('event_id', $eventIds)->delete();
        Event::withTrashed()->where('title', $title)->forceDelete();
        Organizer::withTrashed()->where('id', $this->organizer->id)->forceDelete();
        DB::table('role_user')->where('user_id', $this->user->id)->delete();
        DB::table('personal_access_tokens')->where('tokenable_id', $this->user->id)->delete();
        DB::table('users')->where('id', $this->user->id)->delete();
        DB::beginTransaction(); // restore RefreshDatabase level
    }

    public function test_safe_savepoint_recovers_outer_transaction(): void
    {
        DB::table('events_calendar_summary')->where('event_date', '2027-03-03')->delete();
        $result = DB::transaction(function () {
            \App\Support\SafeSavepoint::run('test.failing_step', function () {
                DB::statement('SELECT * FROM table_that_does_not_exist_xyz');
            });
            // Outer transaction must still be usable.
            DB::table('events_calendar_summary')->insert([
                'event_date' => '2027-03-03',
                'total_events' => 1,
                'created_at' => now(),
                'updated_at' => now(),
            ]);

            return 'committed';
        });

        $this->assertSame('committed', $result);
        $this->assertDatabaseHas('events_calendar_summary', ['event_date' => '2027-03-03']);
    }

    public function test_publish_clears_inherited_healthy_transaction(): void
    {
        if (DB::getDriverName() !== 'pgsql') {
            $this->markTestSkipped('pgsql only');
        }
        // Pooled connection returned mid-transaction (healthy, xid
        // assigned) while Laravel believes level 0: guard must
        // roll it back instead of letting BEGIN become a no-op.
        DB::commit(); // leave RefreshDatabase txn; rows are real
        try {
            $pdo = DB::connection()->getPdo();
            $pdo->exec('BEGIN');
            $pdo->exec("INSERT INTO events_calendar_summary (event_date, total_events, created_at, updated_at) VALUES ('2027-02-01', 1, NOW(), NOW())");
            $this->assertSame(0, DB::transactionLevel());

            $this->publish('Inherited Healthy Tx')->assertStatus(201);
            $this->assertDatabaseHas('events', ['title' => 'Inherited Healthy Tx']);
        } finally {
            DB::table('events_calendar_summary')->where('event_date', '2027-02-01')->delete();
            $this->cleanupCommitted('Inherited Healthy Tx');
        }
    }
}

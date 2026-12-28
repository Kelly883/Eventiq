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

    public function test_publish_immune_to_poisoned_model_callbacks(): void
    {
        // Prod 2026-12-28 12:16 UTC: transaction already aborted
        // before observer savepoints on BOTH attempts (event_id
        // 8, 9). Essential writes are now query-builder inserts:
        // no creating/created callback or observer runs inside
        // the publish transaction at all, so even a callback
        // that deliberately poisons the connection cannot abort
        // publish. Bookkeeping runs after commit in autocommit.
        $calls = 0;
        Event::creating(function () use (&$calls) {
            $calls++;
            try {
                DB::statement('SELECT * FROM table_that_does_not_exist_xyz');
            } catch (\Throwable) {
                // Swallowed — would poison any enclosing transaction.
            }
        });
        Event::created(function () use (&$calls) {
            $calls++;
            throw new \RuntimeException('observer boom');
        });

        $this->publish('Callback Immune')->assertStatus(201);
        $this->assertSame(0, $calls, 'no model callbacks inside publish transaction');
        $this->assertDatabaseHas('events', ['title' => 'Callback Immune']);
        $this->assertSame(3, DB::table('ticket_tiers')->count());
        // After-commit bookkeeping still landed.
        $eventId = DB::table('events')->where('title', 'Callback Immune')->value('id');
        $this->assertDatabaseHas('analytics_events_metrics', ['event_id' => $eventId]);
        $this->assertGreaterThanOrEqual(1, DB::table('audit_logs')
            ->where('target_id', (string) $eventId)->count());
    }

    public function test_publish_survives_missing_bookkeeping_tables(): void
    {
        // Every non-essential table diverged at once: analytics,
        // calendar, cache, audit, webhooks. Publish must still
        // commit event + tiers; bookkeeping fails isolated in
        // autocommit after commit.
        Schema::dropIfExists('analytics_events_metrics');
        Schema::dropIfExists('events_calendar_summary');
        Schema::dropIfExists('cache');
        Schema::dropIfExists('audit_logs');
        Schema::dropIfExists('webhook_delivery_logs');
        Schema::dropIfExists('webhooks');

        $this->publish('No Bookkeeping At All')->assertStatus(201);
        $this->assertDatabaseHas('events', ['title' => 'No Bookkeeping At All']);
        $this->assertSame(3, DB::table('ticket_tiers')->count());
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
        try {
            if (DB::getDriverName() === 'pgsql') {
                DB::statement("DROP TRIGGER IF EXISTS {$name} ON {$table}");
                DB::statement("DROP FUNCTION IF EXISTS {$name}_fn()");
            } else {
                DB::statement("DROP TRIGGER IF EXISTS {$name}");
            }
        } catch (\Throwable) {
        }
    }

    public function test_migration_drops_rogue_publish_triggers_then_publish_works(): void
    {
        // Prod 2026-12-28 12:36 UTC query_trail: events insert
        // returned id, ticket_tiers insert 25P02, nothing between.
        // No migration creates an INSERT trigger on events or
        // ticket_tiers, so any such trigger in prod is divergence.
        $this->createRogueTrigger('events', 'rogue_events_insert');
        $this->createRogueTrigger('ticket_tiers', 'rogue_tiers_insert');
        try {
            $this->publish('Rogue Trigger Blocked')->assertStatus(500);
            $this->assertDatabaseMissing('events', ['title' => 'Rogue Trigger Blocked']);

            $migration = require database_path('migrations/2026_12_28_000003_repair_event_publish_triggers.php');
            $migration->up();
            $migration->up(); // idempotent

            $this->publish('Rogue Trigger Repaired')->assertStatus(201);
            $this->assertDatabaseHas('events', ['title' => 'Rogue Trigger Repaired']);
            $this->assertSame(3, DB::table('ticket_tiers')->count());
        } finally {
            $this->dropRogueTrigger('events', 'rogue_events_insert');
            $this->dropRogueTrigger('ticket_tiers', 'rogue_tiers_insert');
        }
    }

    public function test_tier_insert_failure_cleans_up_partial_event(): void
    {
        // Autocommit essential inserts: event commits, tier insert
        // fails with its REAL error (not masked 25P02), and
        // compensating cleanup removes the orphan event.
        $this->createRogueTrigger('ticket_tiers', 'rogue_tiers_insert');
        try {
            $this->publish('Tier Failure Cleanup')->assertStatus(500);
            $this->assertDatabaseMissing('events', ['title' => 'Tier Failure Cleanup']);
            $this->assertSame(0, DB::table('ticket_tiers')->count());
        } finally {
            $this->dropRogueTrigger('ticket_tiers', 'rogue_tiers_insert');
        }
        // Connection still usable afterwards.
        $this->publish('After Tier Failure')->assertStatus(201);
        $this->assertSame(3, DB::table('ticket_tiers')->count());
    }
}

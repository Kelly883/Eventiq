<?php

namespace Tests\Feature;

use App\Models\Organizer;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Regression: create-event 500 in production (2026-12-28 05:50 EST log)
 * at EventObserver::created -> AnalyticsEventsMetric::firstOrCreate
 * inside EventController::store's transaction. Analytics/calendar
 * bookkeeping is best-effort and must never kill event creation, even
 * when production schema diverges (missing table/column).
 */
class EventObserverResilienceTest extends TestCase
{
    use RefreshDatabase;

    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        $user = User::factory()->create(['role' => 'organizer']);
        Organizer::factory()->create(['user_id' => $user->id]);
        $this->token = $user->createToken('test-token')->plainTextToken;
    }

    private function payload(string $title): array
    {
        return [
            'title' => $title,
            'start_datetime' => now()->addDays(10)->toDateTimeString(),
            'end_datetime' => now()->addDays(10)->addHours(4)->toDateTimeString(),
            'capacity' => 500,
            'status' => 'draft',
            'ticket_tiers' => [['name' => 'Regular', 'price' => 1000, 'quantity' => 100]],
        ];
    }

    public function test_create_event_survives_missing_analytics_table(): void
    {
        Schema::dropIfExists('analytics_events_metrics');

        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $this->payload('No Analytics Table'))
            ->assertStatus(201);

        $this->assertDatabaseHas('events', ['title' => 'No Analytics Table']);
        $this->assertDatabaseCount('ticket_tiers', 1);
    }

    public function test_create_event_survives_missing_calendar_summary_table(): void
    {
        Schema::dropIfExists('events_calendar_summary');

        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $this->payload('No Calendar Table'))
            ->assertStatus(201);

        $this->assertDatabaseHas('events', ['title' => 'No Calendar Table']);
    }

    public function test_corrective_migration_ensures_tables_and_is_idempotent(): void
    {
        Schema::dropIfExists('analytics_events_metrics');
        Schema::dropIfExists('events_calendar_summary');

        $migration = require database_path('migrations/2026_12_28_000001_ensure_event_observer_tables.php');
        $migration->up();
        $migration->up();

        $this->assertTrue(Schema::hasTable('analytics_events_metrics'));
        $this->assertTrue(Schema::hasTable('events_calendar_summary'));
        foreach (['event_id', 'organizer_id', 'total_revenue', 'total_tickets_sold',
            'total_page_views', 'total_ticket_page_views', 'conversion_rate',
            'average_ticket_price', 'peak_sales_hour', 'top_ticket_tier_id',
            'last_updated_at'] as $column) {
            $this->assertTrue(Schema::hasColumn('analytics_events_metrics', $column), $column);
        }

        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $this->payload('After Migration'))
            ->assertStatus(201);
        $this->assertDatabaseCount('analytics_events_metrics', 1);
    }
}

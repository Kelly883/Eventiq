<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\EventsCalendarSummary;
use App\Models\Favorite;
use App\Models\User;
use Illuminate\Database\QueryException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Regression coverage for the 2026-12-17 production migration failure:
 * favorites.user_id must be a UUID FK (users.id is UUID; the original
 * foreignId() blocked every migration from 2026_11_11 onward on
 * Postgres), and EventsCalendarSummary::refreshForDate must be valid
 * Postgres SQL (bare column + aggregates requires GROUP BY).
 */
class FavoritesPostgresRegressionTest extends TestCase
{
    use RefreshDatabase;

    public function test_favorite_can_be_created_for_uuid_user_and_bigint_event(): void
    {
        $user = User::factory()->create();
        $event = Event::factory()->create();

        $favorite = Favorite::create(['user_id' => $user->id, 'event_id' => $event->id]);

        $this->assertSame($user->id, $favorite->user->id);
        $this->assertSame($event->id, $favorite->event->id);
    }

    public function test_duplicate_favorite_is_rejected(): void
    {
        $user = User::factory()->create();
        $event = Event::factory()->create();
        Favorite::create(['user_id' => $user->id, 'event_id' => $event->id]);

        $this->expectException(QueryException::class);
        Favorite::create(['user_id' => $user->id, 'event_id' => $event->id]);
    }

    public function test_favorite_cascades_on_user_delete(): void
    {
        $user = User::factory()->create();
        $event = Event::factory()->create();
        Favorite::create(['user_id' => $user->id, 'event_id' => $event->id]);

        $user->delete();

        $this->assertSame(0, Favorite::count());
    }

    public function test_calendar_summary_refresh_for_date(): void
    {
        $event = Event::factory()->create(['status' => 'published']);
        $date = $event->start_datetime->format('Y-m-d');

        EventsCalendarSummary::refreshForDate($date);

        $this->assertDatabaseHas('events_calendar_summary', [
            'total_events' => 1,
            'published_events' => 1,
        ]);

        // Date with no events removes any stale summary without error.
        EventsCalendarSummary::refreshForDate('1999-01-01');
        $this->assertDatabaseMissing('events_calendar_summary', ['event_date' => '1999-01-01']);
    }
}

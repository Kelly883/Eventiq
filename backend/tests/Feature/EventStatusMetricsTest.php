<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class EventStatusMetricsTest extends TestCase
{
    use RefreshDatabase;

    public function test_pending_review_is_not_active_and_is_filterable(): void
    {
        $role = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        $user = User::factory()->create(['role' => 'organizer', 'role_id' => $role->id]);
        $organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $token = $user->createToken('organizer-token')->plainTextToken;

        foreach (['pending_review', 'draft', 'published'] as $status) {
            Event::factory()->create([
                'organizer_id' => $organizer->id,
                'status' => $status,
                'start_datetime' => now()->addDays(10),
                'end_datetime' => now()->addDays(10)->addHours(4),
            ]);
        }
        // Published but ended: published count includes it, active must not.
        Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'start_datetime' => now()->subDays(2),
            'end_datetime' => now()->subDay(),
        ]);

        $headers = ['Authorization' => 'Bearer '.$token];
        $metrics = $this->withHeaders($headers)
            ->getJson('/api/organizer/dashboard/overview?dateRange=all_time')
            ->assertOk()
            ->json('metrics');

        $this->assertSame(4, $metrics['totalEvents']);
        $this->assertSame(2, $metrics['eventsPublished']);
        $this->assertSame(1, $metrics['activeEvents']);
        $this->assertSame(1, $metrics['pendingReviewEvents']);
        $this->assertSame(1, $metrics['draftEvents']);

        $this->withHeaders($headers)
            ->getJson('/api/organizer/dashboard/events?status=pending_review')
            ->assertOk()
            ->assertJsonPath('pagination.total', 1)
            ->assertJsonPath('events.0.status', 'pending_review');
    }
}

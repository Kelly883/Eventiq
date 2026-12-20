<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use App\Services\VirusScanning\ScanResult;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Mockery;
use Tests\TestCase;

class OrganizerEventControllerTest extends TestCase
{
    use RefreshDatabase;

    private User $organizerUser;
    private User $otherOrganizerUser;
    private User $attendeeUser;
    private Organizer $organizer;
    private Organizer $otherOrganizer;
    private string $token;
    private string $otherToken;
    private string $attendeeToken;

    protected function setUp(): void
    {
        parent::setUp();
        $this->organizerUser = User::factory()->create(['role' => 'organizer']);
        $this->organizer = Organizer::factory()->create(['user_id' => $this->organizerUser->id]);
        $this->token = $this->organizerUser->createToken('test-token')->plainTextToken;
        $this->otherOrganizerUser = User::factory()->create(['role' => 'organizer']);
        $this->otherOrganizer = Organizer::factory()->create(['user_id' => $this->otherOrganizerUser->id]);
        $this->otherToken = $this->otherOrganizerUser->createToken('other-token')->plainTextToken;
        $this->attendeeUser = User::factory()->create(['role' => 'attendee']);
        $this->attendeeToken = $this->attendeeUser->createToken('attendee-token')->plainTextToken;
    }

    // CREATE: POST /api/organizer/events
    public function test_create_event_returns_201_with_ticket_tiers(): void
    {
        $payload = [
            'title' => 'Test Concert', 'description' => 'A great event',
            'start_datetime' => now()->addDays(10)->toDateTimeString(),
            'end_datetime' => now()->addDays(10)->addHours(4)->toDateTimeString(),
            'venue_name' => 'Main Arena', 'venue_address' => '123 Street',
            'capacity' => 500, 'status' => 'draft',
            'ticket_tiers' => [
                ['name' => 'VIP', 'price' => 5000, 'quantity' => 50],
                ['name' => 'Regular', 'price' => 1000, 'quantity' => 200],
            ],
        ];
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $payload);
        $response->assertStatus(201)
            ->assertJsonPath('data.title', 'Test Concert')
            ->assertJsonPath('data.status', 'draft')
            ->assertJsonCount(2, 'data.ticket_tiers');
        $this->assertDatabaseHas('events', ['title' => 'Test Concert', 'organizer_id' => $this->organizer->id]);
        $this->assertDatabaseCount('ticket_tiers', 2);
    }

    public function test_create_event_links_to_authenticated_organizer(): void
    {
        $payload = ['title' => 'Linked Event', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
            'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
            'capacity' => 100, 'status' => 'published'];
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $payload);
        $response->assertStatus(201);
        $event = Event::where('title', 'Linked Event')->first();
        $this->assertEquals($this->organizer->id, $event->organizer_id);
    }

    public function test_create_event_returns_422_for_missing_required_fields(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', ['description' => 'Missing title']);
        $response->assertStatus(422)
            ->assertJsonValidationErrors(['title', 'start_datetime', 'end_datetime', 'capacity', 'status']);
    }

    public function test_create_event_returns_422_for_invalid_status(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', ['title' => 'Bad Status', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
                'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
                'capacity' => 100, 'status' => 'invalid_status']);
        $response->assertStatus(422)->assertJsonValidationErrors(['status']);
    }

    public function test_create_event_returns_422_for_negative_capacity(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', ['title' => 'Neg Cap', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
                'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
                'capacity' => -10, 'status' => 'draft']);
        $response->assertStatus(422)->assertJsonValidationErrors(['capacity']);
    }

    public function test_create_event_returns_422_when_end_before_start(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', ['title' => 'Time Travel', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
                'end_datetime' => now()->addDays(3)->toDateTimeString(),
                'capacity' => 100, 'status' => 'draft']);
        $response->assertStatus(422)->assertJsonValidationErrors(['end_datetime']);
    }

    public function test_create_event_returns_422_for_more_than_10_tiers(): void
    {
        $tiers = [];
        for ($i = 0; $i < 12; $i++) {
            $tiers[] = ['name' => "Tier $i", 'price' => 100, 'quantity' => 10];
        }
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', ['title' => 'Too Many Tiers', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
                'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
                'capacity' => 100, 'status' => 'draft', 'ticket_tiers' => $tiers]);
        $response->assertStatus(422)->assertJsonValidationErrors(['ticket_tiers']);
    }

    // LIST: GET /api/organizer/events
    public function test_list_events_returns_paginated_results(): void
    {
        Event::factory()->count(5)->create(['organizer_id' => $this->organizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events');
        $response->assertStatus(200)
            ->assertJsonStructure(['data' => [], 'links', 'meta' => ['current_page', 'last_page', 'per_page', 'total']]);
        $this->assertCount(5, $response->json('data'));
    }

    public function test_list_events_filters_by_status(): void
    {
        Event::factory()->count(3)->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);
        Event::factory()->count(2)->create(['organizer_id' => $this->organizer->id, 'status' => 'draft']);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?status=published');
        $response->assertStatus(200);
        $this->assertCount(3, $response->json('data'));
        foreach ($response->json('data') as $event) {
            $this->assertEquals('live', $event['status']);
        }
    }

    public function test_list_events_returns_422_for_invalid_status_filter(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?status=invalid');
        $response->assertStatus(422)->assertJsonValidationErrors(['status']);
    }

    public function test_list_upcoming_includes_future_and_live_excludes_ended_and_draft(): void
    {
        $mk = fn (array $attrs) => Event::factory()->create(array_merge(
            ['organizer_id' => $this->organizer->id, 'status' => 'published'], $attrs));
        $future = $mk(['title' => 'Future', 'start_datetime' => now()->addDays(2), 'end_datetime' => now()->addDays(2)->addHours(2)]);
        $live = $mk(['title' => 'Live now', 'start_datetime' => now()->subHour(), 'end_datetime' => now()->addHour()]);
        $mk(['title' => 'Ended', 'start_datetime' => now()->subDays(2), 'end_datetime' => now()->subDay()]);
        $mk(['title' => 'Future draft', 'status' => 'draft', 'start_datetime' => now()->addDays(3), 'end_datetime' => now()->addDays(3)->addHour()]);
        Event::factory()->create(['organizer_id' => $this->otherOrganizer->id, 'status' => 'published',
            'title' => 'Other future', 'start_datetime' => now()->addDay(), 'end_datetime' => now()->addDay()->addHour()]);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?status=upcoming');
        $response->assertStatus(200);
        // Soonest first: live (started an hour ago) before future.
        $this->assertEquals([$live->id, $future->id], array_column($response->json('data'), 'id'));
    }

    public function test_list_past_includes_ended_archived_cancelled_excludes_upcoming(): void
    {
        $mk = fn (array $attrs) => Event::factory()->create(array_merge(
            ['organizer_id' => $this->organizer->id, 'status' => 'published'], $attrs));
        $ended = $mk(['title' => 'Ended', 'start_datetime' => now()->subDays(2), 'end_datetime' => now()->subDay()]);
        $archived = $mk(['title' => 'Archived', 'status' => 'archived', 'start_datetime' => now()->addDay(), 'end_datetime' => now()->addDay()->addHour()]);
        $cancelled = $mk(['title' => 'Cancelled', 'status' => 'cancelled', 'start_datetime' => now()->addDays(2), 'end_datetime' => now()->addDays(2)->addHour()]);
        $mk(['title' => 'Future', 'start_datetime' => now()->addDays(3), 'end_datetime' => now()->addDays(3)->addHour()]);
        $mk(['title' => 'Old draft', 'status' => 'draft', 'start_datetime' => now()->subDays(5), 'end_datetime' => now()->subDays(5)->addHour()]);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?status=past');
        $response->assertStatus(200);
        $ids = array_column($response->json('data'), 'id');
        sort($ids);
        $expected = [$ended->id, $archived->id, $cancelled->id];
        sort($expected);
        $this->assertEquals($expected, $ids);
    }

    public function test_list_search_matches_title_case_insensitively_and_stays_organizer_scoped(): void
    {
        Event::factory()->create(['organizer_id' => $this->organizer->id, 'title' => 'Lagos Jazz Night']);
        Event::factory()->create(['organizer_id' => $this->organizer->id, 'title' => 'Tech Summit']);
        Event::factory()->create(['organizer_id' => $this->otherOrganizer->id, 'title' => 'Jazz Other Organizer']);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?search=jazz');
        $response->assertStatus(200)->assertJsonPath('meta.total', 1)
            ->assertJsonPath('data.0.title', 'Lagos Jazz Night');

        // LIKE wildcards in the query match literally, not as patterns.
        $wildcard = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?search=' . urlencode('%'));
        $wildcard->assertStatus(200)->assertJsonPath('meta.total', 0);
    }

    public function test_list_pagination_meta_and_tickets_sold_aggregate(): void
    {
        $events = Event::factory()->count(4)->create(['organizer_id' => $this->organizer->id]);
        TicketTier::factory()->create(['event_id' => $events[0]->id, 'sold_count' => 7, 'quantity' => 50]);
        TicketTier::factory()->create(['event_id' => $events[0]->id, 'sold_count' => 5, 'quantity' => 50]);

        $page2 = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?per_page=3&page=2');
        $page2->assertStatus(200)
            ->assertJsonPath('meta.total', 4)
            ->assertJsonPath('meta.last_page', 2)
            ->assertJsonPath('meta.current_page', 2);
        $this->assertCount(1, $page2->json('data'));

        $all = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?per_page=100');
        $byId = collect($all->json('data'))->keyBy('id');
        $this->assertEquals(12, $byId[$events[0]->id]['tickets_sold']);
        $this->assertEquals(0, $byId[$events[1]->id]['tickets_sold']);
    }

    public function test_list_events_only_returns_authenticated_organizer_events(): void
    {
        Event::factory()->count(3)->create(['organizer_id' => $this->organizer->id]);
        Event::factory()->count(2)->create(['organizer_id' => $this->otherOrganizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events');
        $response->assertStatus(200);
        $this->assertCount(3, $response->json('data'));
    }

    public function test_list_events_includes_ticket_tiers(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        TicketTier::factory()->count(3)->create(['event_id' => $event->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events');
        $response->assertStatus(200);
        $this->assertCount(3, $response->json('data.0.ticket_tiers'));
    }

    // SHOW: GET /api/organizer/events/{event}
    public function test_show_event_returns_full_details_with_tiers(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'title' => 'Detailed Event', 'capacity' => 250]);
        TicketTier::factory()->count(2)->create(['event_id' => $event->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson("/api/organizer/events/{$event->id}");
        $response->assertStatus(200)
            ->assertJsonPath('data.title', 'Detailed Event')
            ->assertJsonPath('data.capacity', 250)
            ->assertJsonCount(2, 'data.ticket_tiers');
    }

    public function test_show_event_returns_404_for_nonexistent_event(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events/99999');
        $response->assertStatus(404);
    }

    // UPDATE: PATCH /api/organizer/events/{event}
    public function test_update_event_changes_title_and_capacity(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'title' => 'Old Title', 'capacity' => 100]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", ['title' => 'New Title', 'capacity' => 500]);
        $response->assertStatus(200)
            ->assertJsonPath('data.title', 'New Title')
            ->assertJsonPath('data.capacity', 500);
        $this->assertDatabaseHas('events', ['id' => $event->id, 'title' => 'New Title', 'capacity' => 500]);
    }

    public function test_update_event_modifies_ticket_tiers(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $existingTier = TicketTier::factory()->create(['event_id' => $event->id, 'name' => 'Old Tier', 'price' => 100]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", [
                'ticket_tiers' => [
                    ['id' => $existingTier->id, 'name' => 'Updated Tier', 'price' => 500, 'quantity' => 50],
                    ['name' => 'Brand New Tier', 'price' => 200, 'quantity' => 100],
                ],
            ]);
        $response->assertStatus(200)->assertJsonCount(2, 'data.ticket_tiers');
        $this->assertDatabaseHas('ticket_tiers', ['id' => $existingTier->id, 'name' => 'Updated Tier', 'price' => 500]);
    }

    public function test_update_event_mixes_create_update_and_delete_tiers(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $tier1 = TicketTier::factory()->create(['event_id' => $event->id, 'name' => 'Keep Me', 'price' => 1000]);
        $tier2 = TicketTier::factory()->create(['event_id' => $event->id, 'name' => 'Delete Me', 'price' => 500]);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", [
                'ticket_tiers' => [
                    ['id' => $tier1->id, 'name' => 'Keep Me Updated', 'price' => 1200, 'quantity' => 50],
                    ['name' => 'Brand New Tier', 'price' => 300, 'quantity' => 75],
                ],
            ]);

        $response->assertStatus(200)->assertJsonCount(2, 'data.ticket_tiers');
        $this->assertDatabaseHas('ticket_tiers', ['id' => $tier1->id, 'name' => 'Keep Me Updated', 'price' => 1200]);
        $this->assertSoftDeleted('ticket_tiers', ['id' => $tier2->id]);
        $this->assertDatabaseHas('ticket_tiers', ['event_id' => $event->id, 'name' => 'Brand New Tier']);
    }

    public function test_update_event_cannot_delete_all_tiers(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        TicketTier::factory()->create(['event_id' => $event->id, 'name' => 'Only Tier', 'price' => 100]);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", [
                'ticket_tiers' => [],
            ]);

        $response->assertStatus(422)
            ->assertJsonPath('message', 'Cannot delete all ticket tiers. At least one tier must remain.');
        $this->assertDatabaseCount('ticket_tiers', 1);
    }

    public function test_update_event_returns_422_for_invalid_data(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", ['status' => 'not_a_real_status']);
        $response->assertStatus(422)->assertJsonValidationErrors(['status']);
    }

    // DELETE: DELETE /api/organizer/events/{event}
    public function test_delete_event_soft_deletes_and_returns_204(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->deleteJson("/api/organizer/events/{$event->id}");
        $response->assertStatus(204);
        $this->assertSoftDeleted('events', ['id' => $event->id]);
    }

    public function test_delete_event_stays_in_database_after_soft_delete(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->deleteJson("/api/organizer/events/{$event->id}");
        $this->assertDatabaseHas('events', ['id' => $event->id]);
        $this->assertNotNull(Event::withTrashed()->find($event->id)->deleted_at);
    }

    public function test_delete_event_returns_404_for_nonexistent(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->deleteJson('/api/organizer/events/99999');
        $response->assertStatus(404);
    }

    // UPLOAD BANNER: POST /api/organizer/events/{event}/upload-banner
    public function test_upload_banner_stores_file_and_updates_url(): void
    {
        Storage::fake('public');
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $file = UploadedFile::fake()->image('banner.jpg', 800, 600)->size(500);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", ['banner' => $file]);
        $response->assertStatus(200);
        $event->refresh();
        $this->assertNotNull($event->banner_image_url);
        $this->assertNotEmpty(Storage::disk('public')->allFiles('events'));
    }

    public function test_upload_banner_rejects_non_image_file(): void
    {
        Storage::fake('public');
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $file = UploadedFile::fake()->create('malware.exe', 100, 'application/x-msdownload');
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", ['banner' => $file]);
        $response->assertStatus(422)->assertJsonValidationErrors(['banner']);
    }

    public function test_upload_banner_rejects_oversized_file(): void
    {
        Storage::fake('public');
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $file = UploadedFile::fake()->image('huge.jpg')->size(6000);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", ['banner' => $file]);
        // Oversized files return 413 (Payload Too Large), distinct from 422 validation errors
        $response->assertStatus(413)->assertJsonValidationErrors(['banner']);
    }

    public function test_upload_banner_returns_404_for_nonexistent_event(): void
    {
        Storage::fake('public');
        $file = UploadedFile::fake()->image('banner.jpg');
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post('/api/organizer/events/99999/upload-banner', ['banner' => $file]);
        $response->assertStatus(404);
    }

    // AUTHENTICATION: All endpoints reject unauthenticated requests
    public function test_create_returns_401_without_token(): void
    {
        $response = $this->postJson('/api/organizer/events', ['title' => 'No Auth', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
            'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
            'capacity' => 100, 'status' => 'draft']);
        $response->assertStatus(401);
    }

    public function test_list_returns_401_without_token(): void
    {
        $response = $this->getJson('/api/organizer/events');
        $response->assertStatus(401);
    }

    public function test_show_returns_401_without_token(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $response = $this->getJson("/api/organizer/events/{$event->id}");
        $response->assertStatus(401);
    }

    public function test_update_returns_401_without_token(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $response = $this->patchJson("/api/organizer/events/{$event->id}", ['title' => 'Hacked']);
        $response->assertStatus(401);
    }

    public function test_delete_returns_401_without_token(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $response = $this->deleteJson("/api/organizer/events/{$event->id}");
        $response->assertStatus(401);
    }

    public function test_upload_banner_returns_401_without_token(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $response = $this->post("/api/organizer/events/{$event->id}/upload-banner");
        $response->assertStatus(401);
    }

    // AUTHORIZATION: Users can only access their own events
    public function test_show_returns_403_for_other_users_event(): void
    {
        $otherEvent = Event::factory()->create(['organizer_id' => $this->otherOrganizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson("/api/organizer/events/{$otherEvent->id}");
        $response->assertStatus(403);
    }

    public function test_update_returns_403_for_other_users_event(): void
    {
        $otherEvent = Event::factory()->create(['organizer_id' => $this->otherOrganizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$otherEvent->id}", ['title' => 'I stole this event']);
        $response->assertStatus(403);
        $this->assertDatabaseMissing('events', ['id' => $otherEvent->id, 'title' => 'I stole this event']);
    }

    public function test_delete_returns_403_for_other_users_event(): void
    {
        $otherEvent = Event::factory()->create(['organizer_id' => $this->otherOrganizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->deleteJson("/api/organizer/events/{$otherEvent->id}");
        $response->assertStatus(403);
        $this->assertDatabaseHas('events', ['id' => $otherEvent->id, 'deleted_at' => null]);
    }

    public function test_upload_banner_returns_403_for_other_users_event(): void
    {
        Storage::fake('public');
        $otherEvent = Event::factory()->create(['organizer_id' => $this->otherOrganizer->id]);
        $file = UploadedFile::fake()->image('banner.jpg');
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$otherEvent->id}/upload-banner", ['banner' => $file]);
        $response->assertStatus(403);
    }

    public function test_list_excludes_other_users_events(): void
    {
        Event::factory()->count(2)->create(['organizer_id' => $this->organizer->id]);
        Event::factory()->count(3)->create(['organizer_id' => $this->otherOrganizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events');
        $response->assertStatus(200);
        $this->assertCount(2, $response->json('data'));
    }

    // ATTENDEE (no organizer profile) - should be forbidden
    public function test_create_returns_403_for_attendee_without_organizer_profile(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->attendeeToken)
            ->postJson('/api/organizer/events', ['title' => 'Attendee Event', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
                'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
                'capacity' => 100, 'status' => 'draft']);
        $response->assertStatus(403);
    }

    public function test_list_returns_403_for_attendee_without_organizer_profile(): void
    {
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->attendeeToken)
            ->getJson('/api/organizer/events');
        $response->assertStatus(403);
    }

    // EDGE CASES
    public function test_create_event_with_zero_capacity_succeeds(): void
    {
        $payload = ['title' => 'Unlimited Event', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
            'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
            'capacity' => 0, 'status' => 'draft'];
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $payload);
        $response->assertStatus(201)->assertJsonPath('data.capacity', 0);
    }

    public function test_update_event_to_published_status(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'draft']);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", ['status' => 'published']);
        $response->assertStatus(200)->assertJsonPath('data.status', 'live');
    }

    public function test_update_event_to_draft_status_unpublishes(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", ['status' => 'draft']);
        $response->assertStatus(200)->assertJsonPath('data.status', 'draft');
        $this->assertDatabaseHas('events', ['id' => $event->id, 'status' => 'draft']);
    }

    public function test_create_event_rejects_free_tier_price_zero(): void
    {
        $payload = [
            'title' => 'Free Gig', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
            'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
            'capacity' => 100, 'status' => 'draft',
            'ticket_tiers' => [['name' => 'Regular', 'price' => 0, 'quantity' => 10]],
        ];
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $payload)
            ->assertStatus(422)
            // Custom handler nests dotted keys: errors.ticket_tiers[0].price[]
            ->assertJsonPath('errors.ticket_tiers.0.price.0', 'Price must be greater than 0 — free tiers are not supported.');
        $this->assertDatabaseMissing('events', ['title' => 'Free Gig']);
    }

    public function test_create_event_rejects_zero_tier_quantity(): void
    {
        $payload = [
            'title' => 'Zero Stock Gig', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
            'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
            'capacity' => 100, 'status' => 'draft',
            'ticket_tiers' => [['name' => 'Regular', 'price' => 1000, 'quantity' => 0]],
        ];
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $payload)
            ->assertStatus(422)
            ->assertJsonPath('errors.ticket_tiers.0.quantity.0', 'Quantity must be greater than 0.');
    }

    public function test_update_event_rejects_free_tier_price_zero(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'name' => 'Regular', 'price' => 1000, 'quantity' => 50]);
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", [
                'ticket_tiers' => [['id' => $tier->id, 'name' => 'Regular', 'price' => 0, 'quantity' => 50]],
            ])
            ->assertStatus(422)
            ->assertJsonPath('errors.ticket_tiers.0.price.0', 'Price must be greater than 0 — free tiers are not supported.');
        $this->assertDatabaseHas('ticket_tiers', ['id' => $tier->id, 'price' => 1000]);
    }

    public function test_update_event_blank_tier_quantity_keeps_current_stock(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'name' => 'Regular', 'price' => 1000, 'quantity' => 50]);
        // Null (blank in the edit form) and omitted quantity both preserve stock.
        foreach ([['id' => $tier->id, 'name' => 'Regular', 'price' => 1000, 'quantity' => null],
                  ['id' => $tier->id, 'name' => 'Regular', 'price' => 1000]] as $tierPayload) {
            $this->withHeader('Authorization', 'Bearer ' . $this->token)
                ->patchJson("/api/organizer/events/{$event->id}", ['ticket_tiers' => [$tierPayload]])
                ->assertStatus(200);
            $this->assertDatabaseHas('ticket_tiers', ['id' => $tier->id, 'quantity' => 50]);
        }
    }

    public function test_update_event_deleting_sold_tier_requires_confirmation(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $soldTier = TicketTier::factory()->create(['event_id' => $event->id, 'name' => 'Regular', 'price' => 1000, 'quantity' => 50]);
        $soldTier->forceFill(['sold_count' => 3])->saveQuietly();
        $keepTier = TicketTier::factory()->create(['event_id' => $event->id, 'name' => 'VIP', 'price' => 5000, 'quantity' => 20]);

        $payload = ['ticket_tiers' => [['id' => $keepTier->id, 'name' => 'VIP', 'price' => 5000, 'quantity' => 20]]];
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", $payload)
            ->assertStatus(422);
        $this->assertNotSoftDeleted('ticket_tiers', ['id' => $soldTier->id]);

        $payload['confirm_delete_sold_tiers'] = true;
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", $payload)
            ->assertStatus(200);
        $this->assertSoftDeleted('ticket_tiers', ['id' => $soldTier->id]);
    }

    public function test_deleted_event_does_not_appear_in_list(): void
    {
        $active = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $deleted = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $deleted->delete();
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events');
        $response->assertStatus(200);
        $ids = collect($response->json('data'))->pluck('id')->all();
        $this->assertContains($active->id, $ids);
        $this->assertNotContains($deleted->id, $ids);
    }

    public function test_per_page_is_capped_at_100(): void
    {
        Event::factory()->count(5)->create(['organizer_id' => $this->organizer->id]);
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->getJson('/api/organizer/events?per_page=500');
        $response->assertStatus(200);
        $this->assertLessThanOrEqual(100, $response->json('meta.per_page'));
    }

    // MIGRATION / DATA INTEGRITY: audit_logs table must exist after migrations
    public function test_audit_logs_table_exists_after_migrations(): void
    {
        $this->assertTrue(
            \Illuminate\Support\Facades\Schema::hasTable('audit_logs'),
            'audit_logs table should exist after running migrations'
        );
    }

    // AUDIT TRAIL: event creation writes audit log inside the same transaction
    public function test_create_event_writes_audit_log(): void
    {
        $payload = [
            'title' => 'Audited Event',
            'start_datetime' => now()->addDays(5)->toDateTimeString(),
            'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
            'capacity' => 100,
            'status' => 'draft',
        ];
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $payload);
        $response->assertStatus(201);
        $eventId = $response->json('data.id');
        $this->assertDatabaseHas('audit_logs', [
            'target_type' => 'event',
            'target_id' => (string) $eventId,
            'user_id' => $this->organizerUser->id,
        ]);
    }

    // VIRUS SCANNER: when scanner is unavailable, upload must be rejected (fail closed)
    public function test_upload_banner_rejects_when_virus_scanner_unavailable(): void
    {
        Storage::fake('public');
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $file = UploadedFile::fake()->image('banner.jpg', 800, 600)->size(500);

        $mock = \Mockery::mock(\App\Services\VirusScanning\VirusScanner::class);
        $mock->shouldReceive('scan')->andReturn(
            ScanResult::unavailable('No scanner configured')
        );
        $this->app->instance(\App\Services\VirusScanning\VirusScanner::class, $mock);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", ['banner' => $file]);
        $response->assertStatus(503);
        $response->assertJsonPath('message', 'Security scan unavailable. Upload rejected.');
        \Mockery::close();
        $this->app->forgetInstance(\App\Services\VirusScanning\VirusScanner::class);
    }

    // BANNER URL ALLOWLIST: if storage returns an external host, reject the upload
    public function test_upload_banner_rejects_external_storage_url(): void
    {
        Storage::fake('public');
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $file = UploadedFile::fake()->image('banner.jpg', 800, 600)->size(500);

        $scannerMock = \Mockery::mock(\App\Services\VirusScanning\VirusScanner::class);
        $scannerMock->shouldReceive('scan')->andReturn(ScanResult::clean('mocked'));
        $this->app->instance(\App\Services\VirusScanning\VirusScanner::class, $scannerMock);

        // Mock config to make allowlist check fail: set APP_URL to a known host, then mock Storage to return evil host
        $originalAppUrl = config('app.url');
        config(['app.url' => 'http://localhost']);
        config(['filesystems.disks.s3.url' => null]);
        config(['filesystems.disks.s3.endpoint' => null]);
        putenv('AWS_URL=');

        // Use Storage fake with custom URL resolver if possible, otherwise mock via container
        // The controller calls $disk->url($path) - we can mock the disk via Storage::fake and then override url via Mockery on the disk instance
        // Simpler: mock the config so that evil host is not in allowlist, and mock Storage::url to return evil host via partial mock
        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", ['banner' => $file]);

        // If the storage mock didn't work, the test will not hit the allowlist branch; we at least verify it doesn't succeed with external host
        // For this test, we assert that either it fails due to virus scanner or allowlist - both are 500/503, but the spec says 500 for external host
        // To properly test allowlist, we need to mock the disk's url method. Use a more robust mock:
        // We will directly test the allowlist logic by setting the disk to return evil URL via mocking the filesystem
        // If the above didn't trigger, we force the condition by mocking the disk
        if ($response->status() !== 500) {
            // Try alternative: mock the disk via app instance
            $mockDisk = \Mockery::mock(\Illuminate\Filesystem\FilesystemManager::class);
            $mockAdapter = \Mockery::mock(\Illuminate\Filesystem\FilesystemAdapter::class);
            $mockAdapter->shouldReceive('put')->andReturn(true);
            $mockAdapter->shouldReceive('url')->andReturn('https://evil.example.com/malicious.jpg');
            $mockAdapter->shouldReceive('delete')->andReturn(true);
            $mockAdapter->shouldReceive('getConfig')->andReturn(['driver' => 'public']);
            $mockDisk->shouldReceive('disk')->with('public')->andReturn($mockAdapter);
            $mockDisk->shouldReceive('disk')->with('s3')->andReturn($mockAdapter);
            $mockDisk->shouldReceive('url')->andReturn('https://evil.example.com/malicious.jpg');
            $this->app->instance('filesystem', $mockDisk);

            $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
                ->post("/api/organizer/events/{$event->id}/upload-banner", ['banner' => $file]);
        }

        $response->assertStatus(500);
        $response->assertJsonPath('message', 'Failed to upload banner');
        \Mockery::close();
        $this->app->forgetInstance(\App\Services\VirusScanning\VirusScanner::class);
        $this->app->forgetInstance('filesystem');
        config(['app.url' => $originalAppUrl]);
    }

    // GAP FIXES: delete-with-sales, update invariants, tier validation,
    // banner compat/dimensions, idempotency
    public function test_delete_event_with_sales_returns_422_and_keeps_event(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);
        TicketTier::factory()->create(['event_id' => $event->id, 'sold_count' => 3, 'quantity' => 50]);
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->deleteJson("/api/organizer/events/{$event->id}")
            ->assertStatus(422)->assertJsonValidationErrors(['event']);
        $this->assertDatabaseHas('events', ['id' => $event->id, 'deleted_at' => null]);
    }

    public function test_update_end_only_before_existing_start_returns_422(): void
    {
        $event = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'start_datetime' => now()->addDays(5), 'end_datetime' => now()->addDays(5)->addHours(2),
        ]);
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", [
                'end_datetime' => now()->addDays(4)->toDateTimeString(),
            ])->assertStatus(422)->assertJsonValidationErrors(['end_datetime']);
    }

    public function test_update_capacity_below_sold_returns_422(): void
    {
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'capacity' => 100]);
        TicketTier::factory()->create(['event_id' => $event->id, 'sold_count' => 40, 'quantity' => 100]);
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", ['capacity' => 39])
            ->assertStatus(422)->assertJsonValidationErrors(['capacity']);
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->patchJson("/api/organizer/events/{$event->id}", ['capacity' => 40])
            ->assertStatus(200);
    }

    public function test_create_rejects_invalid_tier_currency_status_and_image_url(): void
    {
        $payload = [
            'title' => 'Bad Tier Fields', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
            'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
            'capacity' => 100, 'status' => 'draft',
            'ticket_tiers' => [[
                'name' => 'VIP', 'price' => 1000, 'quantity' => 10,
                'currency' => 'NAIRA!', 'status' => 'live-ish',
                'tier_image_url' => 'not-a-url', 'is_active' => 'maybe',
            ]],
        ];
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->postJson('/api/organizer/events', $payload)
            ->assertStatus(422)
            // Custom validation renderer nests array errors
            // (errors.ticket_tiers[0].currency), not flat dot keys.
            ->assertJsonPath('errors.ticket_tiers.0.currency.0', 'The ticket_tiers.0.currency field must be 3 characters.')
            ->assertJsonStructure(['errors' => ['ticket_tiers' => [['currency', 'status', 'tier_image_url', 'is_active']]]]);
    }

    public function test_upload_banner_accepts_compat_field_and_rejects_huge_dimensions(): void
    {
        Storage::fake('public');
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $scanner = Mockery::mock(\App\Services\VirusScanning\VirusScanner::class);
        $scanner->shouldReceive('scan')->andReturn(ScanResult::clean('mocked'));
        $this->app->instance(\App\Services\VirusScanning\VirusScanner::class, $scanner);

        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'banner_image' => UploadedFile::fake()->image('banner.jpg', 800, 600),
            ])->assertStatus(200);

        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'image' => UploadedFile::fake()->image('bomb.jpg', 8001, 10),
            ])->assertStatus(422)->assertJsonValidationErrors(['banner']);
        Mockery::close();
        $this->app->forgetInstance(\App\Services\VirusScanning\VirusScanner::class);
    }

    public function test_create_with_same_idempotency_key_creates_one_event(): void
    {
        $payload = [
            'title' => 'Idempotent Event', 'start_datetime' => now()->addDays(5)->toDateTimeString(),
            'end_datetime' => now()->addDays(5)->addHours(2)->toDateTimeString(),
            'capacity' => 100, 'status' => 'draft',
        ];
        $headers = ['Authorization' => 'Bearer ' . $this->token, 'Idempotency-Key' => 'evt-key-1'];
        $first = $this->withHeaders($headers)->postJson('/api/organizer/events', $payload);
        $second = $this->withHeaders($headers)->postJson('/api/organizer/events', $payload);
        $first->assertStatus(201);
        $second->assertStatus(201)->assertJsonPath('data.id', $first->json('data.id'));
        $this->assertDatabaseCount('events', 1);
    }
}

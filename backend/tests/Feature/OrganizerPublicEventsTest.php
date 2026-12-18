<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class OrganizerPublicEventsTest extends TestCase
{
    use RefreshDatabase;

    public function test_public_organizer_events_are_published_only(): void
    {
        $organizer = Organizer::factory()->create(['isPublic' => true]);
        Event::factory()->create([
            'organizer_id' => $organizer->id,
            'title' => 'Published Event',
            'status' => 'published',
        ]);
        foreach (['draft', 'cancelled', 'flagged'] as $status) {
            Event::factory()->create([
                'organizer_id' => $organizer->id,
                'title' => ucfirst($status) . ' Event',
                'status' => $status,
            ]);
        }

        $response = $this->getJson("/api/organizers/{$organizer->id}/events")
            ->assertOk()
            ->assertJsonPath('total', 1);

        $this->assertSame(['Published Event'], collect($response->json('events'))->pluck('title')->all());
    }
}

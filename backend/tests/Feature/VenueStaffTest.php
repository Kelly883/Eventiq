<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class VenueStaffTest extends TestCase
{
    use RefreshDatabase;

    private function makeUser(string $role = 'attendee'): User
    {
        $roleModel = Role::firstOrCreate(['name' => $role], ['description' => $role]);
        $user = User::factory()->create(['role' => $role, 'role_id' => $roleModel->id]);
        $user->roles()->syncWithoutDetaching([$roleModel->id]);

        return $user->fresh();
    }

    private function makeEvent(User $owner, array $attrs = []): Event
    {
        $organizer = $owner->organizer()->firstOrCreate([], ['displayName' => $owner->name]);

        return Event::factory()->create(array_merge([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(2),
            'end_datetime' => now()->addDays(2)->addHours(3),
        ], $attrs));
    }

    public function test_organizer_assigns_staff_by_email_idempotently_and_grants_role(): void
    {
        $organizer = $this->makeUser('organizer');
        $event = $this->makeEvent($organizer);
        $staff = $this->makeUser('attendee');

        $response = $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => strtoupper($staff->email)]);
        $response->assertCreated()
            ->assertJsonPath('data.user.id', $staff->id)
            ->assertJsonPath('data.event_id', $event->id)
            ->assertJsonPath('data.role', 'venue_staff');
        $this->assertNotEmpty($response->json('data.id'));
        $this->assertTrue($staff->fresh()->hasRole('venue_staff'));

        // Idempotent re-assign returns the same assignment.
        $again = $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email]);
        $again->assertCreated()->assertJsonPath('data.id', $response->json('data.id'));
        $this->assertDatabaseCount('event_venue_staff', 1);

        $this->actingAs($organizer, 'sanctum')
            ->getJson("/api/venue/events/{$event->id}/staff")
            ->assertOk()->assertJsonCount(1, 'data')
            ->assertJsonPath('data.0.user.email', $staff->email);
    }

    public function test_assign_unknown_email_422_and_non_owner_403_admin_any(): void
    {
        $organizer = $this->makeUser('organizer');
        $other = $this->makeUser('organizer');
        $admin = $this->makeUser('admin');
        $event = $this->makeEvent($organizer);
        $staff = $this->makeUser('attendee');

        $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => 'nobody@example.com'])
            ->assertStatus(422)->assertJsonValidationErrors('email');

        $this->actingAs($other, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email])
            ->assertForbidden();
        $this->actingAs($other, 'sanctum')
            ->getJson("/api/venue/events/{$event->id}/staff")->assertForbidden();

        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email])
            ->assertCreated();
    }

    public function test_unassign_removes_role_only_when_no_assignments_left(): void
    {
        $organizer = $this->makeUser('organizer');
        $eventA = $this->makeEvent($organizer);
        $eventB = $this->makeEvent($organizer);
        $staff = $this->makeUser('attendee');

        foreach ([$eventA, $eventB] as $event) {
            $this->actingAs($organizer, 'sanctum')
                ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email])
                ->assertCreated();
        }

        $this->actingAs($organizer, 'sanctum')
            ->deleteJson("/api/venue/events/{$eventA->id}/staff/{$staff->id}")
            ->assertOk()->assertJsonStructure(['message']);
        $this->assertTrue($staff->fresh()->hasRole('venue_staff'), 'still assigned to event B');

        $this->actingAs($organizer, 'sanctum')
            ->deleteJson("/api/venue/events/{$eventB->id}/staff/{$staff->id}")->assertOk();
        $this->assertFalse($staff->fresh()->hasRole('venue_staff'));

        $this->actingAs($organizer, 'sanctum')
            ->deleteJson("/api/venue/events/{$eventB->id}/staff/{$staff->id}")->assertNotFound();
    }

    public function test_venue_events_scoped_with_real_counts_and_summary(): void
    {
        $organizer = $this->makeUser('organizer');
        $staff = $this->makeUser('attendee');
        $private = $this->makeEvent($organizer, ['is_public' => false, 'status' => 'draft', 'title' => 'Private Draft']);
        $unassigned = $this->makeEvent($organizer, ['title' => 'Not Assigned']);
        $own = $this->makeEvent($staff, ['title' => 'Staff Own Event']);

        $tier = TicketTier::factory()->create(['event_id' => $private->id, 'status' => 'published']);
        $order = Order::create(['user_id' => $staff->id, 'event_id' => $private->id, 'status' => 'completed', 'total_amount' => 100]);
        foreach (['valid', 'valid', 'checked_in'] as $i => $status) {
            Ticket::create([
                'order_id' => $order->id, 'event_id' => $private->id, 'ticket_tier_id' => $tier->id,
                'user_id' => $this->makeUser('attendee')->id,
                'ticket_id' => 'TKT-' . $i, 'status' => $status,
                'checked_in' => $status === 'checked_in',
                'tier' => 'General', 'attendee_name' => 'A', 'attendee_email' => 'a@example.com',
            ]);
        }

        $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$private->id}/staff", ['email' => $staff->email])
            ->assertCreated();

        // Multi-role: assigned (private/draft included) + own, not unassigned.
        $response = $this->actingAs($staff->fresh(), 'sanctum')->getJson('/api/venue/events?per_page=10');
        $response->assertOk()
            ->assertJsonPath('summary.total_events', 2)
            ->assertJsonPath('summary.total_expected', 3)
            ->assertJsonPath('summary.total_checked_in', 1)
            ->assertJsonPath('meta.total', 2);
        $byTitle = collect($response->json('data'))->keyBy('title');
        $this->assertSame('assigned', $byTitle['Private Draft']['access']);
        $this->assertSame('private', $byTitle['Private Draft']['visibility']);
        $this->assertSame(3, $byTitle['Private Draft']['tickets_sold']);
        $this->assertSame(1, $byTitle['Private Draft']['checked_in']);
        $this->assertSame('own', $byTitle['Staff Own Event']['access']);
        $this->assertArrayNotHasKey('Not Assigned', $byTitle->all());

        // Detail loads for assigned private event with tier counts.
        $this->actingAs($staff->fresh(), 'sanctum')
            ->getJson("/api/venue/events/{$private->id}")
            ->assertOk()
            ->assertJsonPath('data.access', 'assigned')
            ->assertJsonPath('data.ticket_tiers.0.expected', 3)
            ->assertJsonPath('data.ticket_tiers.0.checked_in', 1);

        // Unassigned event detail is 404 for staff.
        $this->actingAs($staff->fresh(), 'sanctum')
            ->getJson("/api/venue/events/{$unassigned->id}")->assertNotFound();

        // Organizer sees own; admin sees all.
        $this->actingAs($organizer, 'sanctum')->getJson('/api/venue/events')
            ->assertOk()->assertJsonPath('meta.total', 2);
        $admin = $this->makeUser('admin');
        $this->actingAs($admin, 'sanctum')->getJson('/api/venue/events?per_page=2&page=2')
            ->assertOk()->assertJsonPath('meta.total', 3)->assertJsonCount(1, 'data');
    }

    public function test_assigned_staff_can_check_in_unassigned_cannot(): void
    {
        $organizer = $this->makeUser('organizer');
        $staff = $this->makeUser('attendee');
        $event = $this->makeEvent($organizer);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'status' => 'published']);
        $order = Order::create(['user_id' => $staff->id, 'event_id' => $event->id, 'status' => 'completed', 'total_amount' => 100]);
        $ticket = Ticket::create([
            'order_id' => $order->id, 'event_id' => $event->id, 'ticket_tier_id' => $tier->id,
            'user_id' => $this->makeUser('attendee')->id,
            'ticket_id' => 'TKT-DOOR', 'status' => 'valid',
            'tier' => 'General', 'attendee_name' => 'Door Guest', 'attendee_email' => 'guest@example.com',
        ]);

        // Before assignment: manual check-in refused.
        $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/manual', ['ticket_id' => 'TKT-DOOR', 'event_id' => (string) $event->id])
            ->assertStatus(403);

        $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email])
            ->assertCreated();

        $this->actingAs($staff->fresh(), 'sanctum')
            ->postJson('/api/venue/check-in/manual', ['ticket_id' => 'TKT-DOOR', 'event_id' => (string) $event->id])
            ->assertOk();
        $this->assertTrue((bool) $ticket->fresh()->checked_in);
    }
}

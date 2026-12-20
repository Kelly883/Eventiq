<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Tests\TestCase;

/**
 * PRD steps 325-330 testing gaps (backend side):
 *  - 325: role assign rejects empty userIds / missing roleId
 *  - 326: event create/update rejects end <= start (incl. equal and
 *         split date/time fields, and one-sided patches)
 *  - 328: fraud list endpoints reject end_date before start_date
 *         (snake_case, camelCase and mixed aliases), accept equal
 *         and one-sided ranges
 */
class Testing325To330GapsTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();
        RateLimiter::for('fraud-admin', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        $this->admin = $this->makeUser('admin');
    }

    private function makeUser(string $role): User
    {
        $user = User::factory()->create([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ]);
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user;
    }

    // Step 325 -------------------------------------------------------

    public function test_assign_role_rejects_empty_user_ids_and_missing_role(): void
    {
        $attendeeRole = Role::where('name', 'attendee')->value('id');

        $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/admin/roles/assign', [
                'userIds' => [],
                'roleId' => $attendeeRole,
            ])
            ->assertStatus(400)
            ->assertJsonValidationErrors(['userIds']);

        $target = $this->makeUser('attendee');
        $this->actingAs($this->admin, 'sanctum')
            ->postJson('/api/admin/roles/assign', [
                'userIds' => [$target->id],
            ])
            ->assertStatus(400)
            ->assertJsonValidationErrors(['roleId']);

        // Neither attempt changed the target's role.
        $this->assertSame('attendee', $target->fresh()->role);
    }

    // Step 326 -------------------------------------------------------

    public function test_event_create_rejects_end_equal_to_start_and_split_fields(): void
    {
        $organizerUser = $this->makeUser('organizer');
        Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $token = $organizerUser->createToken('test-token')->plainTextToken;
        $start = now()->addDays(5)->setTime(18, 0);

        // end == start is not "after" — rejected, not a zero-length event.
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->postJson('/api/organizer/events', [
                'title' => 'Zero Length',
                'start_datetime' => $start->toDateTimeString(),
                'end_datetime' => $start->toDateTimeString(),
                'capacity' => 100,
                'status' => 'draft',
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['end_datetime']);

        // Split date/time fields (what the create form sends).
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->postJson('/api/organizer/events', [
                'title' => 'Backwards Split',
                'startDate' => '2027-01-10',
                'startTime' => '18:00',
                'endDate' => '2027-01-10',
                'endTime' => '17:00',
                'capacity' => 100,
                'status' => 'draft',
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['end_datetime']);

        $this->assertDatabaseCount('events', 0);
    }

    public function test_event_update_rejects_end_equal_to_existing_start(): void
    {
        $organizerUser = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $token = $organizerUser->createToken('test-token')->plainTextToken;
        $start = now()->addDays(5)->setTime(18, 0);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'start_datetime' => $start,
            'end_datetime' => $start->copy()->addHours(2),
        ]);

        // One-sided patch: end moved back to exactly the existing start.
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->patchJson("/api/organizer/events/{$event->id}", [
                'end_datetime' => $start->toDateTimeString(),
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['end_datetime']);

        // One-sided patch the other way: start moved to the existing end.
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->patchJson("/api/organizer/events/{$event->id}", [
                'start_datetime' => $start->copy()->addHours(2)->toDateTimeString(),
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['end_datetime']);
    }

    // Step 328 -------------------------------------------------------

    public function test_fraud_alerts_reject_end_before_start(): void
    {
        $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?start_date=2026-12-10&end_date=2026-12-01')
            ->assertStatus(422)
            ->assertJsonValidationErrors(['end_date']);

        // Equal dates and one-sided ranges stay valid.
        $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?start_date=2026-12-10&end_date=2026-12-10')
            ->assertOk();
        $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?end_date=2026-12-01')
            ->assertOk();
    }

    public function test_flagged_transactions_reject_end_before_start_all_aliases(): void
    {
        foreach ([
            'start_date=2026-12-10&end_date=2026-12-01',
            'startDate=2026-12-10&endDate=2026-12-01',
            'startDate=2026-12-10&end_date=2026-12-01',
            'start_date=2026-12-10&endDate=2026-12-01',
        ] as $query) {
            $this->actingAs($this->admin, 'sanctum')
                ->getJson('/api/admin/fraud/flagged-transactions?'.$query)
                ->assertStatus(422)
                ->assertJsonValidationErrors(['end_date']);
        }

        $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/fraud/flagged-transactions?start_date=2026-12-01&end_date=2026-12-10')
            ->assertOk();
    }
}

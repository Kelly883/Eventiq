<?php

namespace Tests\Feature;

use App\Features\Payouts\Models\Payout;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Support\Monitoring;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Batch G1 (steps 301,302,306,309,313,315) backend:
 * organizer profile deletion with blockers (306), analytics
 * end-before-start 422 (309), env-gated monitoring no-op (302/309).
 * 301/313/315 are frontend flows covered in batchG1_301_315.test.tsx
 * (313 backend code expiry/cooldown/501 already in BatchF tests).
 */
class BatchG1FailOpenRemediationTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
    }

    private function makeUser(string $role = 'attendee'): User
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

    private function makeOrganizer(): array
    {
        $user = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $user->id, 'userId' => $user->id,
            'displayName' => 'Amaka Events', 'isPublic' => true,
        ]);

        return [$user, $organizer];
    }

    // ---- 306 ----------------------------------------------------

    public function test_306_profile_deletion_anonymizes_soft_deletes_and_drops_role(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        // Past published event + completed payout: retained, not blockers.
        $past = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->subDays(10), 'end_datetime' => now()->subDays(10)->addHours(3),
        ]);
        $payout = Payout::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'completed',
        ]);

        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertOk()
            ->assertJsonPath('data.deleted', true);

        $row = DB::table('organizers')->where('id', $organizer->id)->first();
        $this->assertNotNull($row, 'organizer row retained for FK history');
        $this->assertNotNull($row->deletedAt, 'soft-deleted');
        $this->assertSame('Deleted organizer', $row->displayName);
        $this->assertFalse((bool) $row->isPublic);
        $this->assertNull($row->email);

        // Financial/historical records untouched.
        $this->assertDatabaseHas('events', ['id' => $past->id]);
        $this->assertDatabaseHas('payouts', ['id' => $payout->id, 'status' => 'completed']);

        // Account stays, organizer role gone.
        $user->refresh();
        $this->assertSame('attendee', $user->role);
        $this->assertFalse($user->roles()->where('name', 'organizer')->exists());

        // Public profile now 404s.
        $this->getJson("/api/organizers/{$organizer->id}")->assertNotFound();
    }

    public function test_306_deletion_refused_409_with_active_event_or_pending_payout(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addDays(5), 'end_datetime' => now()->addDays(5)->addHours(3),
        ]);

        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertStatus(409)
            ->assertJsonPath('blockers.active_events', 1);
        $this->assertNull(DB::table('organizers')->where('id', $organizer->id)->value('deletedAt'));

        // Pending payout alone also blocks.
        [$user2, $organizer2] = $this->makeOrganizer();
        Payout::factory()->create(['organizer_id' => $organizer2->id, 'status' => 'pending']);
        $this->actingAs($user2, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertStatus(409)
            ->assertJsonPath('blockers.pending_payouts', 1);
        $this->assertNull(DB::table('organizers')->where('id', $organizer2->id)->value('deletedAt'));
    }

    public function test_306_deletion_requires_typed_confirmation_and_organizer_role(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'yes'])
            ->assertStatus(422);
        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', [])
            ->assertStatus(422);
        $this->assertNull(DB::table('organizers')->where('id', $organizer->id)->value('deletedAt'));

        $attendee = $this->makeUser('attendee');
        $this->actingAs($attendee, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertStatus(403);

    }

    public function test_306_deletion_requires_authentication(): void
    {
        $this->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertStatus(401);
    }

    // ---- 309 ----------------------------------------------------

    public function test_309_analytics_end_before_start_is_422_on_summary_and_export(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addDays(10), 'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $range = 'startDate=2026-12-01&endDate=2026-11-01';

        $this->actingAs($user, 'sanctum')
            ->getJson("/api/organizer/events/{$event->id}/analytics/summary?{$range}")
            ->assertStatus(422)
            ->assertJsonValidationErrors('endDate');

        $this->actingAs($user, 'sanctum')
            ->getJson("/api/organizer/events/{$event->id}/analytics/export?{$range}")
            ->assertStatus(422)
            ->assertJsonValidationErrors('endDate');
    }

    // ---- 302/309 monitoring --------------------------------------

    public function test_monitoring_is_noop_without_dsn_and_honest_without_package(): void
    {
        Monitoring::resetForTests();
        Config::set('monitoring.sentry_dsn', null);
        $this->assertFalse(Monitoring::configured());
        $this->assertFalse(Monitoring::active());
        $this->assertFalse(Monitoring::captureException(new \RuntimeException('boom')));

        // DSN set but sentry/sentry-laravel not installed: still false,
        // never a fake "reported".
        Config::set('monitoring.sentry_dsn', 'https://examplePublicKey@o0.ingest.sentry.io/0');
        $this->assertTrue(Monitoring::configured());
        if (! function_exists('\\Sentry\\captureException')) {
            $this->assertFalse(Monitoring::active());
            $this->assertFalse(Monitoring::captureException(new \RuntimeException('boom')));
        }
    }
}

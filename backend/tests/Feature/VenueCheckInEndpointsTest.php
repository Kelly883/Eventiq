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
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Tests\TestCase;

class VenueCheckInEndpointsTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        RateLimiter::for('venue-check-in-search', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('venue-check-in-stats', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('venue-check-in-export', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('venue-bulk-check-in', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('venue-detect-duplicate', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('venue-offline-sync', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
    }

    protected function tearDown(): void
    {
        RateLimiter::for('venue-check-in-search', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(60)->by('127.0.0.1'));
        RateLimiter::for('venue-check-in-stats', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(60)->by('127.0.0.1'));
        RateLimiter::for('venue-check-in-export', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(5)->by('127.0.0.1'));
        RateLimiter::for('venue-bulk-check-in', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(30)->by('127.0.0.1'));
        RateLimiter::for('venue-detect-duplicate', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(60)->by('127.0.0.1'));
        RateLimiter::for('venue-offline-sync', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(10)->by('127.0.0.1'));
        parent::tearDown();
    }

    private function makeUser(string $role = 'attendee'): User
    {
        Role::firstOrCreate(['name' => $role], ['description' => $role]);
        $user = User::factory()->create(['emailVerified' => true, 'role' => $role]);
        $user->organizer()->firstOrCreate([], ['displayName' => $user->name ?? 'Test User']);

        if ($role === 'admin') {
            $adminRole = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
            if (!$user->roles()->where('name', 'admin')->exists()) {
                $user->roles()->attach($adminRole);
            }
        } elseif ($role === 'venue_staff') {
            $staffRole = Role::firstOrCreate(['name' => 'venue_staff'], ['description' => 'Venue Staff', 'isSystemRole' => true]);
            if (!$user->roles()->where('name', 'venue_staff')->exists()) {
                $user->roles()->attach($staffRole);
            }
        } elseif ($role === 'attendee') {
            // Remove default organizer role from factory
            $organizerRole = Role::where('name', 'organizer')->first();
            if ($organizerRole && $user->roles()->where('name', 'organizer')->exists()) {
                $user->roles()->detach($organizerRole);
            }
        }

        return $user;
    }

    private function seedEventWithTickets(User $owner, int $ticketCount = 5): array
    {
        $organizer = $owner->organizer ?? $owner->organizer()->create(['displayName' => $owner->name ?? 'Test User']);

        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(7)->toDateTimeString(),
            'end_datetime' => now()->addDays(8)->toDateTimeString(),
        ]);

        $tier = TicketTier::factory()->create([
            'event_id' => $event->id,
            'status' => 'published',
            'quantity' => 100,
            'sold_count' => 0,
            'price' => 15000.00,
        ]);

        $staff = $this->makeUser('venue_staff');
        $event->venueStaff()->attach($staff->id);

        $tickets = [];
        for ($i = 0; $i < $ticketCount; $i++) {
            $order = Order::create([
                'user_id' => $owner->id,
                'event_id' => $event->id,
                'total_amount' => 15000.00,
                'currency' => 'NGN',
                'status' => 'completed',
                'payment_gateway' => 'paystack',
                'payment_intent_id' => 'pi_' . (string) Str::uuid(),
            ]);

            $tickets[] = Ticket::factory()->create([
                'user_id' => $owner->id,
                'event_id' => $event->id,
                'ticket_tier_id' => $tier->id,
                'order_id' => $order->id,
                'status' => 'valid',
                'attendee_name' => 'Attendee ' . $i,
                'attendee_email' => "attendee{$i}@example.com",
                'qr_code_generated_at' => null,
                'qr_code_expires_at' => null,
            ]);
        }

        return ['event' => $event, 'tickets' => $tickets, 'staff' => $staff];
    }

    // ------------------------------------------------------------------
    // GET /api/venue/check-in/search
    // ------------------------------------------------------------------

    public function test_search_requires_authentication(): void
    {
        $this->getJson('/api/venue/check-in/search?event_id=some-id&query=test')
            ->assertUnauthorized();
    }

    public function test_search_requires_venue_staff_role(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $this->actingAs($user, 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=attendee')
            ->assertForbidden();
    }

    public function test_search_returns_matching_tickets_by_ticket_id(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $ticket = $seed['tickets'][0];

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=' . $ticket->ticket_id);

        $response->assertOk()
            ->assertJsonPath('success', true);

        $results = $response->json('data.results');
        $this->assertNotEmpty($results);
        $this->assertEquals($ticket->id, $results[0]['ticket_id']);
    }

    public function test_search_returns_matching_tickets_by_email(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=attendee0@');

        $response->assertOk()
            ->assertJsonPath('success', true);

        $results = $response->json('data.results');
        $this->assertNotEmpty($results);
    }

    public function test_search_returns_matching_tickets_by_name(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=Attendee');

        $response->assertOk()
            ->assertJsonPath('success', true);

        $results = $response->json('data.results');
        $this->assertCount(5, $results);
    }

    public function test_search_results_limited_to_10_items(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 15);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=Attendee');

        $response->assertOk();
        $this->assertLessThanOrEqual(10, count($response->json('data.results')));
    }

    public function test_search_rejects_short_query(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=a')
            ->assertStatus(400);
    }

    public function test_search_rejects_limit_above_10(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=Attendee&limit=11')
            ->assertStatus(422);
    }

    // ------------------------------------------------------------------
    // POST /api/venue/check-in/bulk
    // ------------------------------------------------------------------

    public function test_bulk_check_in_requires_authentication(): void
    {
        $this->postJson('/api/venue/check-in/bulk', [])
            ->assertUnauthorized();
    }

    public function test_bulk_check_in_requires_venue_staff_role(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => [$seed['tickets'][0]->id],
            ])
            ->assertForbidden();
    }

    public function test_bulk_check_in_marks_tickets_as_checked_in(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 5);

        $ticketIds = array_map(fn ($t) => $t->id, $seed['tickets']);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => $ticketIds,
            ]);

        $response->assertOk()
            ->assertJsonPath('data.success_count', 5)
            ->assertJsonPath('data.failure_count', 0);

        foreach ($seed['tickets'] as $ticket) {
            $this->assertEquals('checked_in', $ticket->fresh()->status);
        }
    }

    public function test_bulk_check_in_is_idempotent(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        $ticketIds = array_map(fn ($t) => $t->id, $seed['tickets']);

        // First bulk check-in
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => $ticketIds,
            ])
            ->assertOk();

        // Second bulk check-in (same tickets)
        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => $ticketIds,
            ]);

        $response->assertOk()
            ->assertJsonPath('data.success_count', 3);

        // Verify no double-counting
        foreach ($seed['tickets'] as $ticket) {
            $this->assertEquals('checked_in', $ticket->fresh()->status);
        }
    }

    public function test_bulk_check_in_with_duplicate_ids_deduplicates(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);

        $ticketIds = [$seed['tickets'][0]->id, $seed['tickets'][0]->id, $seed['tickets'][1]->id];

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => $ticketIds,
            ]);

        $response->assertOk()
            ->assertJsonPath('data.success_count', 2);
    }

    public function test_bulk_check_in_returns_per_ticket_results(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => [$seed['tickets'][0]->id, 'nonexistent-id', $seed['tickets'][1]->id],
            ]);

        $response->assertOk();
        $results = $response->json('data.results');
        $this->assertCount(3, $results);
    }

    // ------------------------------------------------------------------
    // GET /api/venue/check-in/stats
    // ------------------------------------------------------------------

    public function test_stats_requires_authentication(): void
    {
        $this->getJson('/api/venue/check-in/stats/some-event')
            ->assertUnauthorized();
    }

    public function test_stats_requires_venue_staff_role(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $this->actingAs($user, 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $seed['event']->id)
            ->assertForbidden();
    }

    public function test_stats_returns_correct_counts(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 10);

        // Check in 4 tickets
        foreach (array_slice($seed['tickets'], 0, 4) as $ticket) {
            $checkInResponse = $this->actingAs($seed['staff'], 'sanctum')
                ->postJson('/api/tickets/' . $ticket->id . '/check-in', []);
            $checkInResponse->assertOk();
        }

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $seed['event']->id);

        $response->assertOk()
            ->assertJsonPath('data.total_capacity', 10)
            ->assertJsonPath('data.total_checked_in', 4)
            ->assertJsonPath('data.total_remaining', 6)
            ->assertJsonPath('data.check_in_rate', 40.0);
    }

    public function test_stats_incremental_with_last_update_at(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 5);

        // Check in 2 tickets
        foreach (array_slice($seed['tickets'], 0, 2) as $ticket) {
            $checkInResponse = $this->actingAs($seed['staff'], 'sanctum')
                ->postJson('/api/tickets/' . $ticket->id . '/check-in', []);
            $checkInResponse->assertOk();
        }

        // Capture the watermark a full second later so the first two
        // check-ins fall strictly before the watermark's second (>=
        // comparison recounts boundary-second check-ins by design).
        sleep(1);
        $lastUpdate = now()->toDateTimeString();

        // Check in 1 more ticket (same second as the watermark or later —
        // the >= comparison must count it as new).
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][2]->id . '/check-in', [])
            ->assertOk();

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $seed['event']->id . '?lastUpdateAt=' . $lastUpdate);

        $response->assertOk()
            ->assertJsonPath('data.total_checked_in', 3)
            ->assertJsonPath('data.new_check_ins_since', 1)
            ->assertJsonPath('data.total_remaining', 2)
            ->assertJsonPath('data.check_in_rate', 60.0);
    }

    public function test_stats_counts_any_checked_in_marker_prd233(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 4);
        // Writers differ: flag-only and timestamp-only must still count.
        $seed['tickets'][0]->forceFill(['checked_in' => true])->saveQuietly();
        $seed['tickets'][1]->forceFill(['checked_in_at' => now()])->saveQuietly();
        $seed['tickets'][2]->forceFill(['status' => 'checked_in'])->saveQuietly();

        $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $seed['event']->id)
            ->assertOk()
            ->assertJsonPath('data.total_checked_in', 3)
            ->assertJsonPath('data.total_remaining', 1);
    }

    // ------------------------------------------------------------------
    // POST /api/venue/check-in/detect-duplicate
    // ------------------------------------------------------------------

    public function test_detect_duplicate_requires_authentication(): void
    {
        $this->postJson('/api/venue/check-in/detect-duplicate', [])
            ->assertUnauthorized();
    }

    public function test_detect_duplicate_requires_venue_staff_role(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => (string) $seed['event']->id,
                'ticket_id' => $seed['tickets'][0]->id,
            ])
            ->assertForbidden();
    }

    public function test_detect_duplicate_detects_already_checked_in_ticket(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        // Check in first ticket
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][0]->id . '/check-in', []);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => (string) $seed['event']->id,
                'ticket_id' => $seed['tickets'][0]->id,
            ]);

        $response->assertOk()
            ->assertJsonPath('data.is_duplicate', true);

        $this->assertNotNull($response->json('data.previous_check_in_at'));
    }

    public function test_detect_duplicate_returns_false_for_valid_ticket(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => (string) $seed['event']->id,
                'ticket_id' => $seed['tickets'][0]->id,
            ]);

        $response->assertOk()
            ->assertJsonPath('data.is_duplicate', false)
            ->assertJsonPath('data.risk_level', 'low');
    }

    // ------------------------------------------------------------------
    // POST /api/venue/check-in/offline-sync
    // ------------------------------------------------------------------

    public function test_offline_sync_requires_authentication(): void
    {
        $this->postJson('/api/venue/check-in/offline-sync', [])
            ->assertUnauthorized();
    }

    public function test_offline_sync_requires_venue_staff_role(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [],
            ])
            ->assertForbidden();
    }

    public function test_offline_sync_syncs_local_check_ins(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);
        $seed['event']->update(['start_datetime' => now()->subMinutes(10)->toDateTimeString()]);

        $localCheckIns = [
            ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => now()->subMinutes(5)->toDateTimeString()],
            ['ticket_id' => $seed['tickets'][1]->id, 'checked_in_at' => now()->subMinutes(3)->toDateTimeString()],
        ];

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => $localCheckIns,
            ]);

        $response->assertOk()
            ->assertJsonPath('data.synced', 2)
            ->assertJsonPath('data.conflicts', 0);

        $this->assertEquals('checked_in', $seed['tickets'][0]->fresh()->status);
        $this->assertEquals('checked_in', $seed['tickets'][1]->fresh()->status);
        $this->assertEquals('synced', $seed['tickets'][0]->fresh()->sync_status);

        $syncedAt0 = \Carbon\Carbon::parse($seed['tickets'][0]->fresh()->checked_in_at);
        $this->assertTrue($syncedAt0->diffInSeconds(now()) <= 5, 'Server-authoritative timestamp should be close to server now');
    }

    public function test_offline_sync_handles_conflicts(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);
        $seed['event']->update(['start_datetime' => now()->subDays(1)]);

        // Manually set server check-in using DB::table to ensure fields are persisted
        $serverCheckInAt = now()->subMinute();
        \Illuminate\Support\Facades\DB::table('tickets')
            ->where('id', $seed['tickets'][0]->id)
            ->update([
                'status' => 'checked_in',
                'checked_in' => 1,
                'checked_in_at' => $serverCheckInAt,
                'checked_in_by' => $seed['staff']->id,
                'sync_status' => 'synced',
            ]);

        // Try to sync an older local check-in for the same ticket
        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [
                    ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => now()->subMinutes(10)->toDateTimeString()],
                ],
            ]);

        $response->assertOk()
            ->assertJsonPath('data.synced', 0)
            ->assertJsonPath('data.conflicts', 1);
    }

    public function test_offline_sync_returns_server_state(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);
        $seed['event']->update(['start_datetime' => now()->subMinutes(10)->toDateTimeString()]);

        // Check in 2 tickets on server
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][0]->id . '/check-in', [])
            ->assertOk();
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][1]->id . '/check-in', [])
            ->assertOk();

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [
                    ['ticket_id' => $seed['tickets'][2]->id, 'checked_in_at' => now()->subMinutes(2)->toDateTimeString()],
                ],
            ]);

        $response->assertOk();
        $serverCheckIns = $response->json('data.server_check_ins');
        $this->assertCount(3, $serverCheckIns);
    }

    public function test_offline_sync_accepts_past_device_timestamp_and_stores_it_separately(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $seed['event']->update(['start_datetime' => now()->subDays(1)]);

        $deviceTime = now()->subHours(2);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [
                    ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => $deviceTime->toDateTimeString(), 'scan_id' => 'scan-past-1'],
                ],
            ]);

        $response->assertOk()
            ->assertJsonPath('data.synced', 1)
            ->assertJsonPath('data.conflicts', 0)
            ->assertJsonPath('data.results.0.status', 'synced')
            ->assertJsonPath('data.results.0.scan_id', 'scan-past-1');

        $ticket = $seed['tickets'][0]->fresh();
        $this->assertEquals('checked_in', $ticket->status);
        $this->assertEquals('scan-past-1', $ticket->device_scan_id);
        $this->assertEquals($deviceTime->toDateTimeString(), \Carbon\Carbon::parse($ticket->device_checked_in_at)->toDateTimeString());
        $this->assertTrue(\Carbon\Carbon::parse($ticket->checked_in_at)->diffInSeconds(now()) <= 5, 'Server timestamp should be close to server now');
    }

    public function test_offline_sync_resync_with_same_scan_id_is_idempotent(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $seed['event']->update(['start_datetime' => now()->subDays(1)]);

        $payload = [
            'event_id' => (string) $seed['event']->id,
            'local_check_ins' => [
                ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => now()->subMinutes(5)->toDateTimeString(), 'client_scan_id' => 'scan-abc'],
            ],
        ];

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', $payload)
            ->assertOk()
            ->assertJsonPath('data.synced', 1)
            ->assertJsonPath('data.conflicts', 0);

        $firstCheckedInAt = $seed['tickets'][0]->fresh()->checked_in_at;

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', $payload)
            ->assertOk()
            ->assertJsonPath('data.synced', 1)
            ->assertJsonPath('data.conflicts', 0)
            ->assertJsonPath('data.results.0.status', 'synced');

        $this->assertEquals(
            \Carbon\Carbon::parse($firstCheckedInAt)->toDateTimeString(),
            \Carbon\Carbon::parse($seed['tickets'][0]->fresh()->checked_in_at)->toDateTimeString()
        );
    }

    public function test_offline_sync_resync_without_scan_id_same_device_time_is_idempotent(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $seed['event']->update(['start_datetime' => now()->subDays(1)]);

        $deviceTime = now()->subMinutes(5)->toDateTimeString();
        $payload = [
            'event_id' => (string) $seed['event']->id,
            'local_check_ins' => [
                ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => $deviceTime],
            ],
        ];

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', $payload)
            ->assertOk()
            ->assertJsonPath('data.synced', 1)
            ->assertJsonPath('data.conflicts', 0);

        // Legacy retry (same device timestamp, no scan_id) is idempotent...
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', $payload)
            ->assertOk()
            ->assertJsonPath('data.synced', 1)
            ->assertJsonPath('data.conflicts', 0);

        // ...but a different device timestamp for the same ticket conflicts.
        $otherPayload = $payload;
        $otherPayload['local_check_ins'][0]['checked_in_at'] = now()->subMinutes(4)->toDateTimeString();
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', $otherPayload)
            ->assertOk()
            ->assertJsonPath('data.conflicts', 1);
    }

    public function test_get_ticket_check_in_route_is_not_allowed(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 1);

        $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/tickets/' . $seed['tickets'][0]->id . '/check-in')
            ->assertStatus(405);
    }

    public function test_search_returns_404_for_trashed_event_but_stats_still_work(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $seed['event']->delete();

        $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=Attendee')
            ->assertStatus(404);

        $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $seed['event']->id)
            ->assertStatus(200);
    }

    public function test_offline_sync_returns_404_for_trashed_event(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 1);
        $seed['event']->delete();

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [],
            ])
            ->assertStatus(404);
    }

    public function test_search_masks_email_unless_query_matches_email(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);

        $byName = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=' . urlencode('Attendee 0'));
        $byName->assertOk();
        $byNameResult = collect($byName->json('data.results'))->firstWhere('ticket_id', $seed['tickets'][0]->id);
        $this->assertEquals('a***@example.com', $byNameResult['attendee_email']);

        $byEmail = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=attendee0@');
        $byEmail->assertOk();
        $byEmailResult = collect($byEmail->json('data.results'))->firstWhere('ticket_id', $seed['tickets'][0]->id);
        $this->assertEquals('attendee0@example.com', $byEmailResult['attendee_email']);
    }

    // ------------------------------------------------------------------
    // GET /api/venue/check-in/export
    // ------------------------------------------------------------------

    public function test_export_requires_authentication(): void
    {
        $this->getJson('/api/venue/check-in/export/some-event')
            ->assertUnauthorized();
    }

    public function test_export_requires_venue_staff_role(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        $this->actingAs($user, 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id)
            ->assertForbidden();
    }

    public function test_export_returns_csv_by_default(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id);

        $response->assertOk();
        $this->assertStringContainsString('text/csv', $response->headers->get('Content-Type'));
        $this->assertStringContainsString('attachment', $response->headers->get('Content-Disposition'));
    }

    public function test_export_returns_json_when_requested(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id . '?format=json');

        $response->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('data.format', 'json');
    }

    public function test_export_respects_time_range_filters(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        // Check in tickets at different times
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][0]->id . '/check-in', [])
            ->assertOk();

        sleep(1);

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][1]->id . '/check-in', [])
            ->assertOk();

        $startTime = now()->subMinutes(5)->toDateTimeString();
        $endTime = now()->toDateTimeString();

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id . '?format=json&start_time=' . $startTime . '&end_time=' . $endTime);

        $response->assertOk();
        $this->assertEquals(2, $response->json('data.total_records'));
    }

    public function test_export_include_no_shows(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 5);

        // Check in only 2 tickets
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][0]->id . '/check-in', [])
            ->assertOk();
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][1]->id . '/check-in', [])
            ->assertOk();

        // Without includeNoShows - only checked_in tickets
        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id . '?format=json');

        $this->assertEquals(2, $response->json('data.total_records'));

        // With includeNoShows - all tickets
        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id . '?format=json&include_no_shows=1');

        $this->assertEquals(5, count($response->json('data.records')));
    }

    public function test_export_include_no_shows_with_time_filter_still_includes_no_shows(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 4);

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][0]->id . '/check-in', [])
            ->assertOk();

        // Range in the future excludes the checked-in ticket, but no-shows
        // are included regardless of the range when includeNoShows is set.
        $futureStart = now()->addHour()->toDateTimeString();

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id . '?format=json&include_no_shows=1&start_time=' . urlencode($futureStart));

        $response->assertOk();
        $this->assertEquals(3, $response->json('data.total_records'));
        $recordIds = collect($response->json('data.records'))->pluck('ticket_id')->all();
        $this->assertNotContains($seed['tickets'][0]->id, $recordIds);
    }

    public function test_export_json_supports_pagination(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 5);

        foreach ($seed['tickets'] as $ticket) {
            $ticket->update(['status' => 'checked_in', 'checked_in' => true, 'checked_in_at' => now()]);
        }

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id . '?format=json&per_page=2');

        $response->assertOk()
            ->assertJsonPath('data.total_records', 5)
            ->assertJsonPath('data.per_page', 2)
            ->assertJsonPath('data.current_page', 1)
            ->assertJsonPath('data.last_page', 3);
        $this->assertCount(2, $response->json('data.records'));
    }

    // ------------------------------------------------------------------
    // Full flow test
    // ------------------------------------------------------------------

    public function test_full_check_in_flow(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 5);
        $seed['event']->update(['start_datetime' => now()->subMinutes(10)->toDateTimeString()]);
        $staff = $seed['staff'];

        // 1. Search for a ticket
        $searchResponse = $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=Attendee');
        $searchResponse->assertOk();
        $this->assertCount(5, $searchResponse->json('data.results'));

        // 2. Bulk check in 3 tickets
        $ticketIds = array_map(fn ($t) => $t->id, array_slice($seed['tickets'], 0, 3));
        $bulkResponse = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => $ticketIds,
            ]);
        $bulkResponse->assertOk()->assertJsonPath('data.success_count', 3);

        // 3. Get stats
        $statsResponse = $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $seed['event']->id);
        $statsResponse->assertOk()
            ->assertJsonPath('data.total_checked_in', 3)
            ->assertJsonPath('data.total_capacity', 5)
            ->assertJsonPath('data.check_in_rate', 60.0);

        // 4. Try checking in a duplicate
        $dupResponse = $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => (string) $seed['event']->id,
                'ticket_id' => $seed['tickets'][0]->id,
            ]);
        $dupResponse->assertOk()->assertJsonPath('data.is_duplicate', true);

        // 5. Offline sync a new check-in
        $syncResponse = $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [
                    ['ticket_id' => $seed['tickets'][3]->id, 'checked_in_at' => now()->subMinutes(2)->toDateTimeString()],
                ],
            ]);
        $syncResponse->assertOk()->assertJsonPath('data.synced', 1);

        // 6. Export as CSV
        $exportResponse = $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id);
        $exportResponse->assertOk();
    }

    public function test_detect_duplicate_enforces_event_access(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        $otherUser = $this->makeUser('venue_staff');
        $otherEvent = \App\Models\Event::factory()->create([
            'organizer_id' => $user->organizer->id,
            'status' => 'published',
            'is_public' => true,
        ]);
        $otherEvent->venueStaff()->attach($otherUser->id);

        $response = $this->actingAs($otherUser, 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => (string) $seed['event']->id,
                'ticket_id' => $seed['tickets'][0]->id,
            ]);

        $response->assertStatus(403);
    }

    public function test_stats_last_update_at_does_not_filter_capacity(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 10);

        foreach (array_slice($seed['tickets'], 0, 4) as $ticket) {
            $this->actingAs($seed['staff'], 'sanctum')
                ->postJson('/api/tickets/' . $ticket->id . '/check-in', [])
                ->assertOk();
        }

        $lastUpdate = now()->subMinutes(2)->toDateTimeString();

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $seed['event']->id . '?lastUpdateAt=' . $lastUpdate);

        $response->assertOk()
            ->assertJsonPath('data.total_capacity', 10)
            ->assertJsonPath('data.total_checked_in', 4);
    }

    public function test_offline_sync_rejects_future_timestamp(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [
                    ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => now()->addDay()->toDateTimeString()],
                ],
            ]);

        $response->assertOk()
            ->assertJsonPath('data.conflicts', 1)
            ->assertJsonPath('data.results.0.status', 'conflict');
    }

    public function test_offline_sync_rejects_before_event_start(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $seed['event']->update(['start_datetime' => now()->addDay()]);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [
                    ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => now()->subDay()->toDateTimeString()],
                ],
            ]);

        $response->assertOk()
            ->assertJsonPath('data.conflicts', 1)
            ->assertJsonPath('data.results.0.status', 'conflict');
    }

    public function test_offline_sync_blocks_fraud_flagged_tickets(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $seed['event']->update(['start_datetime' => now()->subDays(1)]);

        \App\Features\Fraud\Models\FraudEvent::create([
            'ticket_id' => $seed['tickets'][0]->id,
            'event_id' => $seed['event']->id,
            'user_id' => $seed['tickets'][0]->user_id,
            'order_id' => $seed['tickets'][0]->order_id,
            'fraud_type' => 'duplicate_checkin',
            'risk_score' => 0.85,
            'risk_level' => 'high',
            'detection_method' => 'rule_based',
            'status' => 'flagged',
            'reason' => 'Test fraud',
        ]);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [
                    ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => now()->toDateTimeString()],
                ],
            ]);

        $response->assertOk()
            ->assertJsonPath('data.conflicts', 1)
            ->assertJsonPath('data.results.0.status', 'conflict');
    }

    public function test_offline_sync_caps_server_check_ins(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 5);

        foreach ($seed['tickets'] as $ticket) {
            $ticket->update(['status' => 'checked_in', 'checked_in' => true, 'checked_in_at' => now()]);
        }

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [],
            ]);

        $response->assertOk();
        $this->assertLessThanOrEqual(100, count($response->json('data.server_check_ins')));
    }

    // ------------------------------------------------------------------
    // Rate limiting
    // ------------------------------------------------------------------

    public function test_search_rate_limited(): void
    {
        RateLimiter::for('venue-check-in-search', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(20)->by('127.0.0.1'));

        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);

        for ($i = 0; $i < 20; $i++) {
            $this->actingAs($seed['staff'], 'sanctum')
                ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=Attendee')
                ->assertOk();
        }

        $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=Attendee')
            ->assertStatus(429);
    }

    // ------------------------------------------------------------------
    // Regression tests: search casing, stats semantics, detect-duplicate
    // signature, manual fraud/audit, export aliases + CSV safety,
    // offline dedupe + rate limit, bulk 100
    // ------------------------------------------------------------------

    private function makeQrPayload(Ticket $ticket, bool $badSignature = false): string
    {
        $payload = [
            'ticket_id' => $ticket->id,
            'event_id' => $ticket->event_id,
            'nonce' => bin2hex(random_bytes(32)),
            'scanned_count' => 0,
            'generated_at' => now()->toIso8601String(),
        ];
        $payload['signature'] = $badSignature
            ? 'deadbeef'
            : \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::sign($payload);
        return \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::encrypt($payload);
    }

    public function test_search_matches_lowercase_ticket_code(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user);
        $ticket = $seed['tickets'][0];

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $seed['event']->id . '&query=' . urlencode(strtolower($ticket->ticket_id)));

        $response->assertOk();
        $results = $response->json('data.results');
        $this->assertNotEmpty($results);
        $this->assertSame($ticket->id, $results[0]['ticket_id']);
    }

    public function test_stats_watermark_keeps_all_time_totals_and_excludes_void_from_capacity(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 5);
        $seed['tickets'][4]->updateQuietly(['status' => 'void']);

        foreach (array_slice($seed['tickets'], 0, 3) as $ticket) {
            $this->actingAs($seed['staff'], 'sanctum')
                ->postJson('/api/tickets/' . $ticket->id . '/check-in', [])
                ->assertOk();
        }

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $seed['event']->id);

        $response->assertOk()
            ->assertJsonPath('data.total_capacity', 4)
            ->assertJsonPath('data.total_checked_in', 3)
            ->assertJsonPath('data.total_remaining', 1)
            ->assertJsonPath('data.total_void', 1)
            ->assertJsonPath('data.check_in_rate', 75.0);
    }

    public function test_stats_forbidden_for_staff_of_other_event(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $otherSeed = $this->seedEventWithTickets($user, 2);

        $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $otherSeed['event']->id)
            ->assertForbidden();
    }

    public function test_detect_duplicate_with_valid_qr_payload_returns_previous_details(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $ticket = $seed['tickets'][0];

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $ticket->id . '/check-in', [])
            ->assertOk();

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => (string) $seed['event']->id,
                'qr_code_data' => $this->makeQrPayload($ticket),
            ]);

        $response->assertOk()
            ->assertJsonPath('data.is_duplicate', true)
            ->assertJsonPath('data.ticket_id', $ticket->id);
        $this->assertNotNull($response->json('data.previous_check_in_at'));
    }

    public function test_detect_duplicate_rejects_forged_signature_payload(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 2);
        $ticket = $seed['tickets'][0];

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $ticket->id . '/check-in', [])
            ->assertOk();

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => (string) $seed['event']->id,
                'qr_code_data' => $this->makeQrPayload($ticket, true),
            ]);

        $response->assertOk()
            ->assertJsonPath('data.is_duplicate', false)
            ->assertJsonPath('data.risk_level', 'high');
    }

    public function test_manual_check_in_blocks_fraud_and_audits_metadata(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        \App\Features\Fraud\Models\FraudEvent::factory()->create([
            'ticket_id' => $seed['tickets'][0]->id,
            'user_id' => $user->id,
            'fraud_type' => 'duplicate_checkin',
            'status' => 'auto_blocked',
        ]);

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/manual', [
                'event_id' => (string) $seed['event']->id,
                'ticket_id' => $seed['tickets'][0]->ticket_id,
            ])
            ->assertForbidden();

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/manual', [
                'event_id' => (string) $seed['event']->id,
                'ticket_id' => $seed['tickets'][1]->ticket_id,
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'checked_in');

        $audit = \App\Models\AuditLog::where('action', 'manual_check_in')
            ->where('target_id', $seed['tickets'][1]->id)
            ->first();
        $this->assertNotNull($audit);
        $this->assertNotEmpty($audit->metadata);
    }

    public function test_export_camel_case_include_no_shows_and_csv_formula_escaped(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 4);

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/tickets/' . $seed['tickets'][0]->id . '/check-in', [])
            ->assertOk();

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id . '?format=json&includeNoShows=1');
        $response->assertOk();
        $this->assertSame(4, $response->json('data.total_records'));

        $seed['tickets'][1]->updateQuietly([
            'attendee_name' => '=2+5+cmd|calc',
            'status' => 'checked_in',
            'checked_in' => true,
            'checked_in_at' => now(),
        ]);

        $csv = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $seed['event']->id . '?format=csv');
        $csv->assertOk();
        $content = $csv->streamedContent();
        $this->assertStringContainsString("'=2+5+cmd|calc", $content);
        $this->assertStringNotContainsString("\n=2+5+cmd|calc", $content);
        $this->assertDatabaseHas('audit_logs', [
            'action' => 'check_in_export',
            'target_id' => $seed['event']->id,
            'user_id' => $seed['staff']->id,
        ]);
    }

    public function test_offline_sync_deduplicates_local_entries(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);
        $seed['event']->update(['start_datetime' => now()->subMinutes(10)->toDateTimeString()]);

        $local = ['ticket_id' => $seed['tickets'][0]->id, 'checked_in_at' => now()->subMinutes(2)->toDateTimeString()];

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [$local, $local],
            ]);

        $response->assertOk()
            ->assertJsonPath('data.synced', 1)
            ->assertJsonPath('data.conflicts', 0);
        $this->assertCount(1, $response->json('data.results'));
    }

    public function test_offline_sync_is_rate_limited(): void
    {
        \Illuminate\Support\Facades\RateLimiter::for('venue-offline-sync', fn ($request) => \Illuminate\Cache\RateLimiting\Limit::perMinute(10)->by($request->user()?->id ?: $request->ip()));

        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 1);

        for ($i = 0; $i < 10; $i++) {
            $this->actingAs($seed['staff'], 'sanctum')
                ->postJson('/api/venue/check-in/offline-sync', [
                    'event_id' => (string) $seed['event']->id,
                    'local_check_ins' => [],
                ])
                ->assertOk();
        }

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => (string) $seed['event']->id,
                'local_check_ins' => [],
            ])
            ->assertStatus(429);
    }

    public function test_bulk_duplicate_ids_in_payload_counted_once(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 3);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => [
                    $seed['tickets'][0]->id,
                    $seed['tickets'][0]->id,
                    $seed['tickets'][1]->id,
                ],
            ]);

        $response->assertOk()
            ->assertJsonPath('data.total_processed', 3)
            ->assertJsonPath('data.success_count', 2)
            ->assertJsonPath('data.failure_count', 0);
        $this->assertSame(2, $seed['tickets'][0]->fresh()->qr_code_scanned_count); // duplicate scan counted (step 288)
    }

    public function test_bulk_check_in_100_tickets(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 100);
        $ids = array_map(fn ($t) => $t->id, $seed['tickets']);

        $response = $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/bulk', [
                'event_id' => (string) $seed['event']->id,
                'ticket_ids' => $ids,
            ]);

        $response->assertOk()
            ->assertJsonPath('data.success_count', 100)
            ->assertJsonPath('data.failure_count', 0);
        $this->assertSame(1, $seed['tickets'][99]->fresh()->qr_code_scanned_count);
    }

    public function test_full_venue_check_in_flow_search_bulk_stats_duplicate_offline_export(): void
    {
        $user = $this->makeUser();
        $seed = $this->seedEventWithTickets($user, 8);
        $eventId = (string) $seed['event']->id;
        $seed['event']->update(['start_datetime' => now()->subDays(1)->toDateTimeString()]);
        $staff = $seed['staff'];

        // 1. Search: partial name match finds the right ticket, exact code match too.
        $byName = $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $eventId . '&query=' . urlencode('Attendee 1'));
        $byName->assertOk()->assertJsonPath('data.results_count', 1);
        $this->assertSame(
            $seed['tickets'][1]->id,
            collect($byName->json('data.results'))->firstWhere('attendee_name', 'Attendee 1')['ticket_id']
        );

        $byCode = $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/search?event_id=' . $eventId . '&query=' . $seed['tickets'][2]->ticket_id);
        $byCode->assertOk();
        $this->assertContains(
            $seed['tickets'][2]->id,
            collect($byCode->json('data.results'))->pluck('ticket_id')->all()
        );

        // 2. Baseline stats.
        $statsBefore = $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $eventId);
        $statsBefore->assertOk()
            ->assertJsonPath('data.total_checked_in', 0)
            ->assertJsonPath('data.total_capacity', 8)
            ->assertJsonPath('data.check_in_rate', 0.0);
        $watermark = $statsBefore->json('data.last_update_at');

        // Advance past the watermark's second so the delta is unambiguous
        // under the >= boundary-second semantics.
        $this->travel(2)->seconds();

        // 3. Bulk check-in 5 tickets, then repeat (idempotent: no double scan counts).
        $bulkIds = array_map(fn ($t) => $t->id, array_slice($seed['tickets'], 0, 5));
        $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/bulk', ['event_id' => $eventId, 'ticket_ids' => $bulkIds])
            ->assertOk()
            ->assertJsonPath('data.success_count', 5)
            ->assertJsonPath('data.failure_count', 0);

        $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/bulk', ['event_id' => $eventId, 'ticket_ids' => $bulkIds])
            ->assertOk()
            ->assertJsonPath('data.success_count', 5);
        $this->assertSame(2, $seed['tickets'][0]->fresh()->qr_code_scanned_count); // duplicate scan counted (step 288)

        // 4. Stats increased; incremental watermark reports the 5 new check-ins.
        $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $eventId)
            ->assertOk()
            ->assertJsonPath('data.total_checked_in', 5)
            ->assertJsonPath('data.check_in_rate', 62.5);

        $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $eventId . '?lastUpdateAt=' . urlencode($watermark))
            ->assertOk()
            ->assertJsonPath('data.total_checked_in', 5)
            ->assertJsonPath('data.new_check_ins_since', 5);

        // 5. Duplicate detection via real QR payload returns previous details.
        $detect = $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => $eventId,
                'qr_code_data' => $this->makeQrPayload($seed['tickets'][0]),
            ]);
        $detect->assertOk()
            ->assertJsonPath('data.is_duplicate', true)
            ->assertJsonPath('data.previous_check_in_by', (string) $staff->id);
        $this->assertNotNull($detect->json('data.previous_check_in_at'));

        // 6. Offline episode: ticket 6 was checked in at the door (manual) while
        // ticket 5 was scanned offline on a device. Sync must accept 5 and
        // conflict 6 with the server's check-in time.
        $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/manual', [
                'event_id' => $eventId,
                'ticket_id' => $seed['tickets'][6]->ticket_id,
            ])
            ->assertOk();

        $sync = $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => $eventId,
                'local_check_ins' => [
                    ['ticket_id' => $seed['tickets'][5]->id, 'checked_in_at' => now()->subMinutes(30)->toDateTimeString(), 'scan_id' => 'flow-scan-5'],
                    ['ticket_id' => $seed['tickets'][6]->id, 'checked_in_at' => now()->subMinutes(30)->toDateTimeString(), 'scan_id' => 'flow-scan-6'],
                ],
            ]);
        $sync->assertOk()
            ->assertJsonPath('data.synced', 1)
            ->assertJsonPath('data.conflicts', 1);
        $resultsByTicket = collect($sync->json('data.results'))->keyBy('ticket_id');
        $this->assertSame('synced', $resultsByTicket[$seed['tickets'][5]->id]['status']);
        $this->assertSame('conflict', $resultsByTicket[$seed['tickets'][6]->id]['status']);
        $this->assertNotNull($resultsByTicket[$seed['tickets'][6]->id]['server_checked_in_at'] ?? null);
        $this->assertContains(
            $seed['tickets'][5]->id,
            collect($sync->json('data.server_check_ins'))->pluck('ticket_id')->all()
        );
        $this->assertSame('flow-scan-5', $seed['tickets'][5]->fresh()->device_scan_id);

        // 7. Export CSV contains the 7 checked-in tickets, not the no-show.
        $export = $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $eventId . '?format=csv');
        $export->assertOk();
        $this->assertStringStartsWith('text/csv', $export->headers->get('Content-Type'));
        $csv = method_exists($export, 'streamedContent') ? $export->streamedContent() : $export->getContent();
        $this->assertStringContainsString($seed['tickets'][0]->id, $csv);
        $this->assertStringContainsString($seed['tickets'][5]->id, $csv);
        $this->assertStringNotContainsString($seed['tickets'][7]->id, $csv);

        $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/stats/' . $eventId)
            ->assertOk()
            ->assertJsonPath('data.total_checked_in', 7);
    }
}

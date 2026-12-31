<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Ticket;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Unified offline sync protocol v2: one canonical endpoint
 * (GET /offline-sync/tickets), deprecated alias, device secret
 * issuance, ownership/offline gates, delta + tombstones, inbox.
 */
class OfflineSyncUnifiedTest extends TestCase
{
    use RefreshDatabase;

    private function organizerWithEvent(array $eventOverrides = []): array
    {
        $role = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer']);
        $user = User::factory()->create();
        $user->roles()->attach($role);
        $organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $event = Event::factory()->create(array_merge([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'start_datetime' => now()->addHours(12), // inside offline door window
            'end_datetime' => now()->addHours(16),
        ], $eventOverrides));
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);

        return [$user, $event, $tier];
    }

    private function makeTicket(Event $event, TicketTier $tier, array $overrides = []): Ticket
    {
        return Ticket::factory()->create(array_merge([
            'event_id' => $event->id,
            'ticket_tier_id' => $tier->id,
            'status' => 'valid',
        ], $overrides));
    }

    /** Register via the real endpoint; returns [token, secret, response]. */
    private function registerDevice(User $user, ?string $token = null): array
    {
        $token ??= strtolower(bin2hex(random_bytes(32)));
        $response = $this->actingAs($user, 'sanctum')
            ->postJson('/api/notifications/device-tokens', [
                'token' => $token,
                'provider' => 'offline',
                'device_type' => 'web',
                'offline_enabled' => true,
            ]);
        $response->assertCreated();

        return [$token, $response->json('data.deviceSecret'), $response];
    }

    private function sync(User $user, string $token, ?string $secret, string $query = '')
    {
        return $this->actingAs($user, 'sanctum')
            ->getJson('/api/offline-sync/tickets'.$query, array_filter([
                'X-Device-Token' => $token,
                'X-Device-Secret' => $secret,
            ]));
    }

    public function test_registration_issues_secret_once_and_hides_secrets(): void
    {
        [$user] = $this->organizerWithEvent();
        [$token, $secret, $response] = $this->registerDevice($user);

        $this->assertNotEmpty($secret);
        $response->assertJsonPath('data.provider', 'offline')
            ->assertJsonPath('data.offlineEnabled', true)
            ->assertJsonMissingPath('data.token')
            ->assertJsonMissingPath('data.token_hash')
            ->assertJsonMissingPath('data.token_encrypted');

        $device = PushNotificationDevice::where('user_id', $user->id)->first();
        $this->assertNotSame($secret, $device->device_secret, 'secret must be hashed at rest');
        $this->assertArrayNotHasKey('token_hash', $device->toArray());
        $this->assertArrayNotHasKey('device_secret', $device->toArray());

        // Plain re-registration without offline_enabled does not re-issue.
        $again = $this->actingAs($user, 'sanctum')
            ->postJson('/api/notifications/device-tokens', [
                'token' => $token, 'provider' => 'offline', 'device_type' => 'web',
            ]);
        $again->assertCreated()->assertJsonMissingPath('data.deviceSecret');
    }

    public function test_legacy_fcm_payload_is_accepted_as_compat_shim(): void
    {
        [$user] = $this->organizerWithEvent();

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/device-tokens', [
                'fcm_token' => 'fcm-token-'.bin2hex(random_bytes(8)),
                'platform' => 'web',
            ])
            ->assertCreated()
            ->assertJsonPath('data.provider', 'fcm')
            ->assertJsonMissingPath('data.token_hash');
    }

    public function test_duplicate_token_across_users_conflicts_even_with_transfer(): void
    {
        // Audit 2026-12-30 #14: a self-asserted transfer flag must
        // never reassign a live device; owner unregister is the path.
        [$user] = $this->organizerWithEvent();
        [$other] = $this->organizerWithEvent();
        [$token] = $this->registerDevice($user);

        $this->actingAs($other, 'sanctum')
            ->postJson('/api/notifications/device-tokens', [
                'token' => $token, 'provider' => 'offline', 'device_type' => 'web',
                'offline_enabled' => true,
            ])
            ->assertStatus(409)
            ->assertJsonPath('reason', 'device_token_conflict');

        $this->actingAs($other, 'sanctum')
            ->postJson('/api/notifications/device-tokens', [
                'token' => $token, 'provider' => 'offline', 'device_type' => 'web',
                'offline_enabled' => true, 'transfer' => true,
            ])
            ->assertStatus(409)
            ->assertJsonPath('reason', 'device_token_conflict');

        $device = PushNotificationDevice::where('token_hash', hash('sha256', $token))->first();
        $this->assertSame($user->id, $device->user_id);

        // After the owner unregisters, a new owner may register it.
        $device->delete();
        $this->actingAs($other, 'sanctum')
            ->postJson('/api/notifications/device-tokens', [
                'token' => $token, 'provider' => 'offline', 'device_type' => 'web',
                'offline_enabled' => true,
            ])
            ->assertCreated();
        $this->assertSame($other->id,
            PushNotificationDevice::where('token_hash', hash('sha256', $token))->first()->user_id);
    }

    public function test_sync_envelope_shape_and_no_pii_leakage(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $ticket = $this->makeTicket($event, $tier, [
            'attendee_email' => 'secret-attendee@example.com',
        ]);
        [$token, $secret] = $this->registerDevice($user);

        $response = $this->sync($user, $token, $secret);
        $response->assertOk()
            ->assertJsonPath('data.protocolVersion', 2)
            ->assertJsonStructure(['data' => [
                'serverTime', 'lastSyncedAt', 'syncVersion', 'events', 'tiers',
                'tickets', 'deletedTicketIds', 'hasMore', 'nextCursor', 'maxCacheAgeHours',
            ]]);

        $tickets = $response->json('data.tickets');
        $this->assertCount(1, $tickets);
        $row = $tickets[0];
        $this->assertSame($ticket->id, $row['id']);
        $this->assertSame($ticket->ticket_id, $row['orderNumber']);
        foreach (['attendeeEmail', 'paymentIntentId', 'checkedInBy', 'eventName', 'tierName'] as $leaked) {
            $this->assertArrayNotHasKey($leaked, $row, "$leaked must not be in the venue cache");
        }
        $this->assertStringNotContainsString('secret-attendee@example.com', $response->getContent());

        $events = $response->json('data.events');
        $this->assertSame((string) $event->id, $events[0]['id']);
        $this->assertArrayHasKey('latitude', $events[0]);
        $this->assertArrayHasKey('checkInOpensAt', $events[0]);
        $this->assertSame((string) $tier->id, $response->json('data.tiers.0.id'));
        $this->assertGreaterThan(0, $response->json('data.syncVersion'));
    }

    public function test_sync_requires_secret_and_ownership_and_offline_enabled(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $this->makeTicket($event, $tier);
        [$token, $secret] = $this->registerDevice($user);
        [$other] = $this->organizerWithEvent();

        // Missing secret header.
        $this->actingAs($user, 'sanctum')
            ->getJson('/api/offline-sync/tickets', ['X-Device-Token' => $token])
            ->assertStatus(400);

        // Wrong secret.
        $this->sync($user, $token, 'wrong-secret')->assertStatus(404);

        // Another user's device (valid secret, wrong owner): no attendee list.
        $this->sync($other, $token, $secret)->assertStatus(404);

        // Offline disabled gate.
        PushNotificationDevice::where('user_id', $user->id)->update(['offline_enabled' => false]);
        $this->sync($user, $token, $secret)
            ->assertStatus(403)
            ->assertJsonPath('reason', 'offline_disabled');
    }

    public function test_started_today_event_is_included(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent([
            'start_datetime' => now()->subHours(2),
            'end_datetime' => now()->addHours(2),
        ]);
        $ticket = $this->makeTicket($event, $tier);
        [$token, $secret] = $this->registerDevice($user);

        $response = $this->sync($user, $token, $secret);
        $response->assertOk();
        $this->assertContains($ticket->id, collect($response->json('data.tickets'))->pluck('id')->all());
    }

    public function test_delta_includes_event_edit_propagation(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $ticket = $this->makeTicket($event, $tier);
        [$token, $secret] = $this->registerDevice($user);

        $since = now()->subMinute()->toIso8601String();
        // Backdate ticket, then edit only the event.
        Ticket::where('id', $ticket->id)->update(['updated_at' => now()->subHour()]);
        $event->update(['title' => 'Renamed Event']);

        $response = $this->sync($user, $token, $secret, '?last_sync_at='.urlencode($since));
        $response->assertOk();
        $this->assertContains($ticket->id, collect($response->json('data.tickets'))->pluck('id')->all());
        $this->assertSame('Renamed Event', $response->json('data.events.0.name'));
    }

    public function test_tombstones_for_void_refund_and_delete(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $voided = $this->makeTicket($event, $tier);
        $refunded = $this->makeTicket($event, $tier);
        $deleted = $this->makeTicket($event, $tier);
        [$token, $secret] = $this->registerDevice($user);

        $voided->update(['status' => 'void']);
        $refunded->update(['status' => 'void', 'refund_status' => 'completed']);
        $deleted->delete();

        $response = $this->sync($user, $token, $secret);
        $response->assertOk();
        $deletedIds = $response->json('data.deletedTicketIds');
        foreach ([$voided->id, $refunded->id, $deleted->id] as $id) {
            $this->assertContains($id, $deletedIds);
        }
        // Void/refunded tickets are tombstone-only, never in the list.
        $listed = collect($response->json('data.tickets'))->pluck('id')->all();
        $this->assertNotContains($voided->id, $listed);
        $this->assertNotContains($refunded->id, $listed);
    }

    public function test_soft_deleted_event_does_not_crash_sync(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $this->makeTicket($event, $tier);
        [$token, $secret] = $this->registerDevice($user);

        $event->delete();

        $response = $this->sync($user, $token, $secret);
        $response->assertOk();
        $this->assertSame([], $response->json('data.tickets'));
        $this->assertNotEmpty($response->json('data.deletedTicketIds'));
    }

    public function test_cursor_pagination_has_more_is_correct(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        foreach (range(1, 3) as $i) {
            $this->makeTicket($event, $tier);
        }
        [$token, $secret] = $this->registerDevice($user);

        $page1 = $this->sync($user, $token, $secret, '?per_page=2');
        $page1->assertOk()->assertJsonPath('data.hasMore', true);
        $this->assertCount(2, $page1->json('data.tickets'));

        $page2 = $this->sync($user, $token, $secret, '?per_page=2&cursor='.$page1->json('data.nextCursor'));
        $page2->assertOk()->assertJsonPath('data.hasMore', false)
            ->assertJsonPath('data.nextCursor', null);
        $this->assertCount(1, $page2->json('data.tickets'));

        $ids = array_merge(
            collect($page1->json('data.tickets'))->pluck('id')->all(),
            collect($page2->json('data.tickets'))->pluck('id')->all()
        );
        $this->assertCount(3, array_unique($ids));
    }

    public function test_last_synced_minutes_ago_sign_and_stale_helper(): void
    {
        [$user] = $this->organizerWithEvent();
        $this->registerDevice($user);
        $device = PushNotificationDevice::where('user_id', $user->id)->first();

        $device->forceFill(['last_sync_at' => now()->subMinutes(30)])->save();
        $this->assertSame(30, $device->fresh()->lastSyncedMinutesAgo());
        $this->assertTrue($device->fresh()->isStale(15));
        $this->assertFalse($device->fresh()->isStale(60));

        $device->markSynced();
        $this->assertSame(0, $device->fresh()->lastSyncedMinutesAgo());
    }

    public function test_inbox_check_in_applies_and_conflicts_idempotently(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $ticket = $this->makeTicket($event, $tier);
        [$token, $secret] = $this->registerDevice($user);
        $headers = ['X-Device-Token' => $token, 'X-Device-Secret' => $secret];

        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/enqueue', [
            'client_id' => $token,
            'op_type' => 'check_in',
            'entity_id' => $ticket->id,
            'client_mutation_id' => 'mut-1',
            'payload' => ['ticket_id' => $ticket->id, 'scanned_at' => now()->toIso8601String()],
        ], $headers)->assertOk();

        $applied = $this->actingAs($user, 'sanctum')
            ->postJson('/api/offline-sync/apply-due', [], $headers);
        $applied->assertOk()->assertJsonPath('results.0.status', 'applied');
        $this->assertNotNull($ticket->fresh()->checked_in_at);
        $this->assertSame('checked_in', $ticket->fresh()->status);

        // Same mutation replay: idempotent no-op.
        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/enqueue', [
            'client_id' => $token,
            'op_type' => 'check_in',
            'entity_id' => $ticket->id,
            'client_mutation_id' => 'mut-1',
            'payload' => ['ticket_id' => $ticket->id],
        ], $headers)->assertOk();
        $replay = $this->actingAs($user, 'sanctum')
            ->postJson('/api/offline-sync/apply-due', [], $headers);
        $replay->assertOk();
        // Applied rows are not re-queued; replay is a no-op.
        $this->assertSame([], $replay->json('results'));

        // Different mutation on the same ticket: conflict + server state.
        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/enqueue', [
            'client_id' => $token,
            'op_type' => 'check_in',
            'entity_id' => $ticket->id,
            'client_mutation_id' => 'mut-2',
            'payload' => ['ticket_id' => $ticket->id],
        ], $headers)->assertOk();
        $conflict = $this->actingAs($user, 'sanctum')
            ->postJson('/api/offline-sync/apply-due', [], $headers);
        $conflict->assertOk()
            ->assertJsonPath('results.0.status', 'conflict')
            ->assertJsonPath('results.0.server_state.status', 'checked_in');
    }

    public function test_inbox_requires_device_secret(): void
    {
        [$user] = $this->organizerWithEvent();
        [$token] = $this->registerDevice($user);

        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/enqueue', [
            'client_id' => $token,
            'op_type' => 'check_in',
            'entity_id' => 'x',
            'client_mutation_id' => 'mut-x',
            'payload' => [],
        ], ['X-Device-Token' => $token])->assertStatus(400);
    }

    public function test_fraud_held_ticket_syncs_with_held_flag(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $held = $this->makeTicket($event, $tier, ['qr_code_data' => 'TCK-HELD']);
        $clear = $this->makeTicket($event, $tier, ['qr_code_data' => 'TCK-CLEAR']);
        \App\Features\Fraud\Models\FraudEvent::factory()->create([
            'ticket_id' => $held->id,
            'status' => 'pending',
        ]);
        [$token, $secret] = $this->registerDevice($user);

        $tickets = collect($this->sync($user, $token, $secret)->assertOk()->json('data.tickets'))
            ->keyBy('id');
        $this->assertTrue($tickets[(string) $held->id]['fraudHeld']);
        $this->assertFalse($tickets[(string) $clear->id]['fraudHeld']);
    }

    public function test_canonical_sync_is_throttled_per_user_and_device(): void
    {
        [$user] = $this->organizerWithEvent();
        [$token, $secret] = $this->registerDevice($user);

        // 60/min user+device bucket: first 60 pass, 61st is 429
        // (canonical route was previously unthrottled).
        for ($i = 0; $i < 60; $i++) {
            $this->sync($user, $token, $secret)->assertOk();
        }
        $this->sync($user, $token, $secret)->assertStatus(429);

        // A different device for the same user has its own bucket.
        [$token2, $secret2] = $this->registerDevice($user);
        $this->sync($user, $token2, $secret2)->assertOk();
    }

    // ── PRD step 159 ────────────────────────────────────────────────
    public function test_uppercase_hex_device_token_can_sync_and_patch(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $this->makeTicket($event, $tier);
        $token = strtoupper(bin2hex(random_bytes(32)));
        [, $secret] = $this->registerDevice($user, $token);

        // Sync lowercases the header before hashing; registration did
        // not, so an uppercase-registered device could never sync.
        $this->sync($user, $token, $secret)->assertOk();
        $this->sync($user, strtolower($token), $secret)->assertOk();

        $this->actingAs($user, 'sanctum')
            ->patchJson("/api/notifications/device-tokens/{$token}/offline-status", ['offline_enabled' => false])
            ->assertOk()->assertJsonPath('offline_enabled', false);
        // Other user's device / unknown token: 404 (anti-enumeration).
        $other = User::factory()->create();
        $this->actingAs($other, 'sanctum')
            ->patchJson("/api/notifications/device-tokens/{$token}/offline-status", ['offline_enabled' => true])
            ->assertNotFound();
        // Invalid body and absurd token length: 422.
        $this->actingAs($user, 'sanctum')
            ->patchJson("/api/notifications/device-tokens/{$token}/offline-status", ['offline_enabled' => 'yes-please'])
            ->assertStatus(422);
        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/notifications/device-tokens/' . str_repeat('a', 600) . '/offline-status', ['offline_enabled' => true])
            ->assertStatus(422);
    }

    public function test_sync_includes_tickets_grouped_by_event_and_updates_last_sync(): void
    {
        [$user, $event, $tier] = $this->organizerWithEvent();
        $t1 = $this->makeTicket($event, $tier);
        $t2 = $this->makeTicket($event, $tier);
        [$token, $secret] = $this->registerDevice($user);

        $r = $this->sync($user, $token, $secret)->assertOk();
        $grouped = $r->json('data.ticketsByEvent');
        $this->assertIsArray($grouped);
        $ids = collect($grouped)->firstWhere('eventId', $event->id)['ticketIds'] ?? [];
        $this->assertEqualsCanonicalizing([(string) $t1->id, (string) $t2->id], array_map('strval', $ids));
        $device = PushNotificationDevice::where('user_id', $user->id)->first();
        $this->assertNotNull($device->last_sync_at);
    }
}

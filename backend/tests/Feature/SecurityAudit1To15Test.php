<?php

namespace Tests\Feature;

use App\Features\CheckIn\Services\CheckInService;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Compliance\Services\ComplianceReportService;
use App\Features\Inventory\Models\TicketInventory;
use App\Features\OfflineSync\Models\OfflineSyncInboxItem;
use App\Features\OfflineSync\Services\OfflineSyncEngine;
use App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck;
use App\Features\OrganizerOnboarding\Services\OrganizerKycService;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Services\PushNotificationService;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\Session;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Regression suite for security audit 2026-12-30 findings #1-15.
 * (#10/#11 resolve masking/password also covered in
 * ResolvePayoutAccountTest; #3 private bucket in
 * InfraAudit20261229Test; #14 transfer in OfflineSyncUnifiedTest.)
 */
class SecurityAudit1To15Test extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['organizer-public', 'qr-verify', 'inventory-adjust'] as $name) {
            RateLimiter::for($name, fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        }
    }

    private function makeUser(string $role = 'attendee', array $attrs = []): User
    {
        $roleModel = Role::firstOrCreate(['name' => $role], ['description' => $role, 'isSystemRole' => true]);
        $user = User::factory()->create(array_merge([
            'role' => $role,
            'role_id' => $roleModel->id,
            'status' => 'active',
            'emailVerified' => true,
        ], $attrs));
        $user->roles()->syncWithoutDetaching([$roleModel->id]);

        return $user->fresh();
    }

    /** @return array{owner:User,event:Event,tier:TicketTier,staff:User} */
    private function seedEvent(array $overrides = []): array
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);
        $event = Event::factory()->create(array_merge([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->subHour(),
            'end_datetime' => now()->addHours(3),
        ], $overrides));
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'quantity' => 100, 'sold_count' => 0, 'price' => 15000,
        ]);
        $staff = $this->makeUser('venue_staff');
        $event->venueStaff()->attach($staff->id);

        return ['owner' => $owner, 'event' => $event, 'tier' => $tier, 'staff' => $staff];
    }

    private function seedTicket(array $seed, array $overrides = []): Ticket
    {
        $buyer = $this->makeUser();
        $order = Order::create([
            'user_id' => $buyer->id,
            'event_id' => $seed['event']->id,
            'total_amount' => 15000, 'currency' => 'NGN', 'status' => 'completed',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_' . Str::uuid(),
        ]);

        return Ticket::factory()->create(array_merge([
            'user_id' => $buyer->id,
            'event_id' => $seed['event']->id,
            'ticket_tier_id' => $seed['tier']->id,
            'order_id' => $order->id,
            'status' => 'valid',
            'ticket_id' => 'TCK-' . Str::uuid(),
            'attendee_name' => $buyer->name,
            'attendee_email' => $buyer->email,
        ], $overrides));
    }

    // ── #1 seeded admin credential ────────────────────────────────

    public function test_seeded_admin_migration_creates_no_known_credential(): void
    {
        $source = file_get_contents(database_path(
            'migrations/2026_09_26_070000_create_render_admin_user.php'
        ));
        $this->assertStringNotContainsString('Hash::make', $source);
        $this->assertStringNotContainsString("DB::table('users')", $source);
    }

    public function test_rotation_migration_invalidates_seeded_admin_credential(): void
    {
        $admin = $this->makeUser('admin', [
            'email' => 'keltech2025@gmail.com',
            'passwordHash' => Hash::make('previously-known-value'),
        ]);
        $session = Session::create([
            'userId' => $admin->id,
            'token' => hash('sha256', Str::random(64)),
            'expiresAt' => now()->addDay(),
        ]);
        $pat = $admin->createToken('cli')->plainTextToken;
        $this->withToken($pat)->getJson('/api/auth/me')->assertOk();

        $migration = require database_path(
            'migrations/2026_12_31_000015_security_audit_1_15_admin_rotation_kyc_unique.php'
        );
        $migration->up();

        $admin->refresh();
        $this->assertFalse(Hash::check('previously-known-value', $admin->passwordHash));
        $this->assertTrue((bool) $admin->must_change_password);
        $this->assertNotNull($admin->password_changed_at);
        $this->assertNotNull($session->fresh()->revokedAt);
        $this->withToken($pat)->getJson('/api/auth/me')->assertUnauthorized();
    }

    // ── #2 lowercase bearer scheme ────────────────────────────────

    public function test_lowercase_bearer_scoped_pat_is_rejected(): void
    {
        $user = $this->makeUser();
        $scoped = $user->createToken('scoped', ['events:read'])->plainTextToken;

        $this->withHeaders(['Authorization' => 'Bearer ' . $scoped])
            ->getJson('/api/auth/me')->assertForbidden();
        // The bypass: lowercase scheme must hit the same gate.
        $this->withHeaders(['Authorization' => 'bearer ' . $scoped])
            ->getJson('/api/auth/me')->assertForbidden();
        $this->withHeaders(['Authorization' => 'BEARER ' . $scoped])
            ->getJson('/api/auth/me')->assertForbidden();
    }

    public function test_lowercase_bearer_stale_pat_is_rejected(): void
    {
        $user = $this->makeUser();
        $pat = $user->createToken('cli')->plainTextToken;
        $user->forceFill(['password_changed_at' => now()->addMinute()])->save();

        $this->withHeaders(['Authorization' => 'bearer ' . $pat])
            ->getJson('/api/auth/me')->assertUnauthorized();
    }

    public function test_lowercase_bearer_unscoped_pat_still_works(): void
    {
        $user = $this->makeUser();
        $pat = $user->createToken('cli')->plainTextToken;

        $this->withHeaders(['Authorization' => 'bearer ' . $pat])
            ->getJson('/api/auth/me')->assertOk()->assertJsonPath('id', $user->id);
    }

    public function test_lowercase_bearer_logout_revokes_session_and_pat(): void
    {
        // Logout revocation must parse the scheme case-insensitively
        // like BearerTokenAuth, or 'bearer <token>' authenticates
        // but the credential survives logout.
        $user = $this->makeUser();
        $plain = Str::random(64);
        $session = Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plain),
            'expiresAt' => now()->addDay(),
        ]);

        $this->withHeaders(['Authorization' => 'bearer ' . $plain])
            ->postJson('/api/auth/logout')->assertOk();
        $this->assertNotNull($session->fresh()->revokedAt);

        $pat = $user->createToken('cli')->plainTextToken;
        $patId = explode('|', $pat)[0];
        $this->withHeaders(['Authorization' => 'bearer ' . $pat])
            ->postJson('/api/auth/logout')->assertOk();
        $this->assertDatabaseMissing('personal_access_tokens', ['id' => $patId]);
    }

    public function test_lowercase_bearer_scoped_pat_is_guest_on_public_routes(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $owner->id, 'userId' => $owner->id, 'isPublic' => true,
        ]);
        $scoped = $owner->createToken('scoped', ['events:read'])->plainTextToken;

        // OptionalBearer: scoped PAT (any scheme case) = guest, so
        // isOwner must be false even though the token is the owner's.
        $this->withHeaders(['Authorization' => 'bearer ' . $scoped])
            ->getJson("/api/organizers/{$organizer->id}")
            ->assertOk()
            ->assertJsonPath('data.isOwner', false);
    }

    // ── #3 compliance report object names ─────────────────────────

    public function test_compliance_report_path_has_random_component(): void
    {
        Storage::fake('local');
        config([
            'filesystems.disks.s3.bucket' => null,
            'filesystems.disks.s3_private.bucket' => null,
        ]);

        $result = app(ComplianceReportService::class)->generate('user_access', [], 42);

        $this->assertMatchesRegularExpression(
            '#^compliance-reports/42-user_access-\d{14}-[A-Za-z0-9]{32}\.csv$#',
            $result['result_location']
        );
        Storage::disk('local')->assertExists($result['result_location']);
    }

    // ── #4 orphan avatar prune ────────────────────────────────────

    public function test_prune_keeps_attendee_and_organizer_avatars(): void
    {
        Storage::fake('public');
        $attendee = $this->makeUser();
        $attendee->forceFill(['avatar_url' => 'avatars/' . $attendee->id . '/me.jpg'])->save();
        $owner = $this->makeUser('organizer');
        Organizer::factory()->create([
            'user_id' => $owner->id, 'userId' => $owner->id,
            'avatarUrl' => 'avatars/' . $owner->id . '/logo.jpg',
        ]);

        $disk = Storage::disk('public');
        $disk->put('avatars/' . $attendee->id . '/me.jpg', 'x');
        $disk->put('avatars/' . $owner->id . '/logo.jpg', 'x');
        $disk->put('avatars/orphan/old.jpg', 'x');
        // Age everything past the cutoff.
        foreach ($disk->allFiles('avatars') as $file) {
            touch($disk->path($file), now()->subDays(30)->timestamp);
        }

        $this->artisan('organizer:prune-orphan-avatars', ['--days' => 7])
            ->assertSuccessful();

        $disk->assertExists('avatars/' . $attendee->id . '/me.jpg');
        $disk->assertExists('avatars/' . $owner->id . '/logo.jpg');
        $disk->assertMissing('avatars/orphan/old.jpg');

        $this->artisan('organizer:prune-orphan-avatars', ['--days' => 0])
            ->assertFailed();
    }

    // ── #5/#7 scanned_at bounds ───────────────────────────────────

    public function test_backdated_scan_cannot_resurrect_ended_event(): void
    {
        $seed = $this->seedEvent([
            'start_datetime' => now()->subDays(3),
            'end_datetime' => now()->subDays(3)->addHours(4),
        ]);
        $ticket = $this->seedTicket($seed);

        $result = app(CheckInService::class)->checkIn($ticket, $seed['staff'], [
            'scanned_at' => now()->subDays(3)->addHour(), // during the event
            'method' => 'test',
        ]);

        $this->assertSame('invalid_status', $result['outcome']);
        $this->assertSame('valid', $ticket->fresh()->status);
    }

    public function test_backdated_scan_cannot_resurrect_expired_qr(): void
    {
        $seed = $this->seedEvent();
        $ticket = $this->seedTicket($seed, [
            'qr_code_expires_at' => now()->subDays(2),
        ]);

        $result = app(CheckInService::class)->checkIn($ticket, $seed['staff'], [
            'scanned_at' => now()->subDays(2)->subHour(), // before expiry
            'method' => 'test',
        ]);

        $this->assertSame('invalid_status', $result['outcome']);
        $this->assertSame('valid', $ticket->fresh()->status);
    }

    public function test_recent_offline_scan_applies_after_event_end_with_server_receipt_time(): void
    {
        $seed = $this->seedEvent([
            'start_datetime' => now()->subHours(5),
            'end_datetime' => now()->subHour(),
        ]);
        $ticket = $this->seedTicket($seed);
        $scannedAt = now()->subHours(2); // during event, synced late

        $result = app(CheckInService::class)->checkIn($ticket, $seed['staff'], [
            'scanned_at' => $scannedAt,
            'device_checked_in_at' => $scannedAt,
            'method' => 'offline_inbox',
        ]);

        $this->assertSame('checked_in', $result['outcome']);
        $fresh = $ticket->fresh();
        // checked_in_at is server receipt, device claim preserved apart.
        $this->assertTrue($fresh->checked_in_at->greaterThan(now()->subMinutes(5)));
        $this->assertLessThan(2, abs($fresh->device_checked_in_at->diffInSeconds($scannedAt)));
    }

    public function test_offline_engine_rejects_ancient_scanned_at(): void
    {
        $seed = $this->seedEvent([
            'start_datetime' => now()->subDays(4),
            'end_datetime' => now()->subDays(4)->addHours(4),
        ]);
        $ticket = $this->seedTicket($seed);
        $engine = new OfflineSyncEngine();
        $item = $engine->enqueue('device-1', 'check_in', (string) $ticket->id, 'mut-ancient', [
            'ticket_id' => $ticket->id,
            'event_id' => $seed['event']->id,
            'scanned_at' => now()->subDays(4)->addHour()->toIso8601String(),
        ]);

        $result = $engine->applySingle($item, $seed['staff']);

        $this->assertSame('conflict', $result['status']);
        $this->assertSame('valid', $ticket->fresh()->status);
    }

    // ── #6 inventory adjust ───────────────────────────────────────

    public function test_inventory_adjust_capacity_is_cross_tier_and_lock_serialized(): void
    {
        $seed = $this->seedEvent(['capacity' => 150]);
        $tier2 = TicketTier::factory()->create([
            'event_id' => $seed['event']->id, 'status' => 'published',
            'quantity' => 50, 'sold_count' => 0, 'price' => 1000,
        ]);
        TicketInventory::factory()->create([
            'event_id' => $seed['event']->id, 'ticket_tier_id' => $seed['tier']->id,
            'total_allocated' => 100, 'total_sold' => 0,
        ]);
        TicketInventory::factory()->create([
            'event_id' => $seed['event']->id, 'ticket_tier_id' => $tier2->id,
            'total_allocated' => 50, 'total_sold' => 0,
        ]);
        $url = "/api/organizer/events/{$seed['event']->id}/inventory/adjust";

        // 100 + 60 > capacity 150 across tiers.
        $this->actingAs($seed['owner'], 'sanctum')
            ->patchJson($url, ['tierIdOrWindowId' => (string) $tier2->id, 'newQuantity' => 60])
            ->assertStatus(400);

        // While another adjust holds the per-event lock: 409, no write.
        $lock = Cache::lock('inventory-adjust:event:' . $seed['event']->id, 30);
        $this->assertTrue($lock->acquire());
        try {
            $this->actingAs($seed['owner'], 'sanctum')
                ->patchJson($url, ['tierIdOrWindowId' => (string) $tier2->id, 'newQuantity' => 40])
                ->assertStatus(409);
        } finally {
            $lock->release();
        }
        $this->assertSame(50, (int) $tier2->fresh()->quantity);

        // Sold floor: quantity cannot drop below live sold_count.
        $tier2->forceFill(['sold_count' => 45])->save();
        $this->actingAs($seed['owner'], 'sanctum')
            ->patchJson($url, ['tierIdOrWindowId' => (string) $tier2->id, 'newQuantity' => 40])
            ->assertStatus(400);
        $this->assertSame(50, (int) $tier2->fresh()->quantity);
    }

    // ── #8 KYC duplicate identity/business ────────────────────────

    public function test_verified_identity_and_cac_hashes_are_unique(): void
    {
        $a = Organizer::factory()->create([
            'kyc_status' => 'verified', 'identity_hash' => str_repeat('a', 64),
            'kyb_status' => 'verified', 'cac_hash' => str_repeat('b', 64),
        ]);
        $b = Organizer::factory()->create();

        $this->expectException(\Illuminate\Database\UniqueConstraintViolationException::class);
        $b->forceFill(['kyc_status' => 'verified', 'identity_hash' => str_repeat('a', 64)])->save();
    }

    public function test_admin_cannot_approve_duplicate_identity_check(): void
    {
        $winner = Organizer::factory()->create([
            'kyc_status' => 'verified', 'identity_hash' => str_repeat('c', 64),
        ]);
        $loser = Organizer::factory()->create(['kyc_status' => 'manual_review']);
        $check = OrganizerVerificationCheck::create([
            'organizer_id' => $loser->id,
            'type' => 'identity_bvn',
            'provider' => 'sandbox',
            'status' => 'manual_review',
            'subject_hash' => str_repeat('c', 64),
            'subject_last4' => '1234',
            'result_code' => 'duplicate_identity',
        ]);
        $admin = $this->makeUser('admin');

        $this->expectException(\Illuminate\Validation\ValidationException::class);
        app(OrganizerKycService::class)->reviewCheck($check, 'approve', 'looks fine', $admin->id);
    }

    // ── #9 deleted owner profile ──────────────────────────────────

    public function test_deleted_owner_organizer_profile_is_not_public(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $owner->id, 'userId' => $owner->id,
            'isPublic' => true, 'emailPublic' => true, 'phonePublic' => true,
        ]);
        $this->getJson("/api/organizers/{$organizer->id}")->assertOk();

        $owner->forceFill(['status' => 'deleted', 'anonymized_at' => now()])->save();

        $this->getJson("/api/organizers/{$organizer->id}")->assertNotFound();
        $this->getJson("/api/organizers/{$organizer->id}/events")->assertNotFound();

        $viewer = $this->makeUser();
        $this->actingAs($viewer, 'sanctum')
            ->postJson("/api/organizers/{$organizer->id}/follow")
            ->assertNotFound();
        $this->actingAs($viewer, 'sanctum')
            ->postJson("/api/organizers/{$organizer->id}/contact", [
                'subject' => 'Hello there',
                'message' => 'A sufficiently long message body.',
            ])->assertNotFound();
    }

    // ── #12/#13 offline purge ownership ───────────────────────────

    private function queuedOp(string $clientId, string $mutation): OfflineSyncInboxItem
    {
        return OfflineSyncInboxItem::create([
            'client_id' => $clientId,
            'op_type' => 'check_in',
            'entity_id' => (string) Str::uuid(),
            'client_mutation_id' => $mutation,
            'status' => 'queued',
            'attempts' => 0,
            'payload' => [],
        ]);
    }

    public function test_rotate_with_victim_token_does_not_purge_victim_ops(): void
    {
        $victim = $this->makeUser();
        $attacker = $this->makeUser();
        $service = new PushNotificationService(null);
        $service->registerDevice($victim->id, 'victim-token-1', 'offline', 'web');
        $op = $this->queuedOp('victim-token-1', 'mut-victim');

        $this->actingAs($attacker, 'sanctum')
            ->withHeaders(['X-Device-Token' => 'victim-token-1'])
            ->postJson('/api/me/device-token/rotate')
            ->assertOk();

        $this->assertNotNull($op->fresh(), 'victim queued op must survive');
        $this->assertNotNull(
            PushNotificationDevice::where('token_hash', hash('sha256', 'victim-token-1'))->first()
        );

        // Owner rotate does purge.
        $this->actingAs($victim, 'sanctum')
            ->withHeaders(['X-Device-Token' => 'victim-token-1'])
            ->postJson('/api/me/device-token/rotate')
            ->assertOk();
        $this->assertNull($op->fresh());
    }

    public function test_register_previous_token_and_unregister_do_not_purge_victim_ops(): void
    {
        $victim = $this->makeUser();
        $attacker = $this->makeUser();
        $service = new PushNotificationService(null);
        $service->registerDevice($victim->id, 'victim-token-2', 'offline', 'web');
        $op = $this->queuedOp('victim-token-2', 'mut-victim-2');

        // Naming victim token as previous_token.
        $service->registerDevice($attacker->id, 'attacker-token', 'offline', 'web',
            previousToken: 'victim-token-2');
        $this->assertNotNull($op->fresh());

        // Unregistering victim token as attacker.
        $service->unregisterDevice('victim-token-2', $attacker->id);
        $this->assertNotNull($op->fresh());
        $this->assertNotNull(
            PushNotificationDevice::where('token_hash', hash('sha256', 'victim-token-2'))->first()
        );

        // Owner unregister purges.
        $service->unregisterDevice('victim-token-2', $victim->id);
        $this->assertNull($op->fresh());
    }

    // ── #15 QR verify status allowlist ────────────────────────────

    private function qrPayload(Ticket $ticket): string
    {
        $nonce = bin2hex(random_bytes(32));
        $payload = [
            'ticket_id' => $ticket->id,
            'event_id' => $ticket->event_id,
            'nonce' => $nonce,
            'scanned_count' => 0,
            'generated_at' => now()->toIso8601String(),
        ];
        $payload['signature'] =
            \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::sign($payload);
        $ticket->updateQuietly(['qr_nonce' => $nonce]);

        return \App\Features\QRCodeTicketing\Services\QRCodeEncryptionService::encrypt($payload);
    }

    public function test_qr_verify_rejects_refunded_and_cancelled_tickets(): void
    {
        $seed = $this->seedEvent();
        foreach (['refunded', 'cancelled', 'purged', 'pending'] as $status) {
            $ticket = $this->seedTicket($seed, ['status' => $status]);
            $payload = $this->qrPayload($ticket);

            $this->actingAs($seed['staff'], 'sanctum')
                ->postJson('/api/venue/check-in/qr', [
                    'encrypted_payload' => $payload,
                    'event_id' => $seed['event']->id,
                ])
                ->assertForbidden()
                ->assertJsonPath('success', false)
                ->assertJsonPath('data.status', $status);

            $buyer = User::find($ticket->user_id);
            $this->actingAs($buyer, 'sanctum')
                ->postJson('/api/tickets/verify-qr', ['qr_code_data' => $payload])
                ->assertForbidden()
                ->assertJsonPath('success', false)
                ->assertJsonPath('data.status', $status);
        }

        // Valid ticket still verifies.
        $ticket = $this->seedTicket($seed);
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in/qr', [
                'encrypted_payload' => $this->qrPayload($ticket),
                'event_id' => $seed['event']->id,
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'valid');
    }
}

<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Refunds\Models\RefundPolicy;
use App\Models\ApiKey;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Permission;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use App\Models\Webhook;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Regression suite for security audit 2026-12-30 findings #16-30.
 * #16 (QR status allowlist) is covered by
 * SecurityAudit1To15Test::test_qr_verify_rejects_refunded_and_cancelled_tickets
 * (venue + user paths, refunded/cancelled/purged/pending).
 * #24/#25/#29 (frontend) are covered in
 * frontend/src/__tests__/securityAudit16_30.test.tsx.
 * #26/#27 unit-level cases are in
 * tests/Unit/SecurityAudit16To30UnitTest.php.
 */
class SecurityAudit16To30Test extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['venue-check-in-export', 'admin-write', 'qr-verify', 'public-api'] as $name) {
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

    /** @return array{owner:User,organizer:Organizer,event:Event,tier:TicketTier,staff:User} */
    private function seedEvent(): array
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->subHour(),
            'end_datetime' => now()->addHours(3),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'quantity' => 100, 'sold_count' => 0, 'price' => 15000,
        ]);
        $staff = $this->makeUser('venue_staff');
        $event->venueStaff()->attach($staff->id);

        return compact('owner', 'organizer', 'event', 'tier', 'staff');
    }

    private function seedCheckedInTicket(array $seed, string $email): Ticket
    {
        $buyer = $this->makeUser('attendee', ['email' => $email]);
        $order = Order::create([
            'user_id' => $buyer->id,
            'event_id' => $seed['event']->id,
            'total_amount' => 15000, 'currency' => 'NGN', 'status' => 'completed',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_'.Str::uuid(),
        ]);

        return Ticket::factory()->create([
            'user_id' => $buyer->id,
            'event_id' => $seed['event']->id,
            'ticket_tier_id' => $seed['tier']->id,
            'order_id' => $order->id,
            'status' => 'checked_in',
            'checked_in' => true,
            'checked_in_at' => now(),
            'ticket_id' => 'TCK-'.Str::uuid(),
            'attendee_name' => $buyer->name,
            'attendee_email' => $email,
        ]);
    }

    // ── #17 venue export email masking ────────────────────────────

    public function test_venue_export_masks_attendee_emails_for_assigned_staff(): void
    {
        $seed = $this->seedEvent();
        $this->seedCheckedInTicket($seed, 'adaeze.attendee@example.test');
        $url = '/api/venue/check-in/export/'.$seed['event']->id;

        // Assigned door staff: masked in JSON and CSV.
        $json = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson($url.'?format=json')
            ->assertOk()
            ->json('data.records.0.attendee_email');
        $this->assertNotSame('adaeze.attendee@example.test', $json);
        $this->assertStringContainsString('@example.test', (string) $json);

        $csv = $this->actingAs($seed['staff'], 'sanctum')
            ->get($url.'?format=csv')
            ->assertOk()
            ->streamedContent();
        $this->assertStringNotContainsString('adaeze.attendee@example.test', $csv);

        // The event's own organizer keeps raw emails.
        $this->actingAs($seed['owner'], 'sanctum')
            ->getJson($url.'?format=json')
            ->assertOk()
            ->assertJsonPath('data.records.0.attendee_email', 'adaeze.attendee@example.test');
    }

    // ── #18 high-risk custom role assignment ──────────────────────

    public function test_plain_admin_cannot_assign_role_carrying_high_risk_permission(): void
    {
        $admin = $this->makeUser('admin');
        $super = $this->makeUser('superadmin');
        $target = $this->makeUser();
        $target2 = $this->makeUser();

        $role = Role::create(['name' => 'audit-helper', 'description' => 'x', 'isSystemRole' => false]);
        $perm = Permission::firstOrCreate(
            ['name' => 'audit.view_restricted'],
            ['description' => 'x', 'riskLevel' => 'high']
        );
        $role->permissions()->attach($perm->id);

        // Path 1: POST /api/admin/roles/{role}/assign
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/roles/{$role->id}/assign", ['userId' => $target->id])
            ->assertForbidden();
        $this->assertFalse($target->fresh()->roles()->where('roles.id', $role->id)->exists());

        // Path 2: POST /api/admin/roles/assign
        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/roles/assign', [
                'userIds' => [$target->id], 'roleId' => $role->id,
            ])
            ->assertForbidden();
        $this->assertFalse($target->fresh()->roles()->where('roles.id', $role->id)->exists());

        // Superadmin still needs explicit confirmation + reason.
        $this->actingAs($super, 'sanctum')
            ->postJson("/api/admin/roles/{$role->id}/assign", ['userId' => $target->id])
            ->assertStatus(400);
        $this->actingAs($super, 'sanctum')
            ->postJson("/api/admin/roles/{$role->id}/assign", [
                'userId' => $target->id,
                'confirmHighRisk' => true,
                'reason' => 'audit support rotation',
            ])
            ->assertOk();
        $this->assertTrue($target->fresh()->roles()->where('roles.id', $role->id)->exists());

        // A custom role without high-risk permissions stays
        // assignable by a plain admin (no over-blocking).
        $plain = Role::create(['name' => 'greeter', 'description' => 'x', 'isSystemRole' => false]);
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/roles/{$plain->id}/assign", ['userId' => $target2->id])
            ->assertOk();
    }

    // ── #19 admin-setup fail closed ───────────────────────────────

    public function test_admin_setup_fails_closed_without_configured_token(): void
    {
        // Testing environment, no token configured: previously this
        // created a superadmin for anyone who asked.
        config(['setup.setup_token' => null]);
        $payload = [
            'name' => 'Root Admin', 'email' => 'root@example.test',
            'password' => 'SecurePass123!', 'password_confirmation' => 'SecurePass123!',
        ];
        $this->postJson('/api/auth/admin-setup', $payload)->assertNotFound();
        $this->assertDatabaseMissing('users', ['email' => 'root@example.test']);

        config(['setup.setup_token' => '']);
        $this->postJson('/api/auth/admin-setup', $payload)->assertNotFound();

        // With a configured token presented, bootstrap works.
        config(['setup.setup_token' => 'operator-token']);
        $this->withHeader('X-Admin-Setup-Token', 'operator-token')
            ->postJson('/api/auth/admin-setup', $payload)
            ->assertCreated();
    }

    // ── #20/#21 account deletion cascade ──────────────────────────

    public function test_account_deletion_anonymizes_organizer_and_revokes_credentials(): void
    {
        $user = $this->makeUser('organizer', [
            'email' => 'leaving@example.test',
            'passwordHash' => Hash::make('password123'),
        ]);
        $organizer = Organizer::factory()->create([
            'user_id' => $user->id, 'userId' => $user->id,
            'displayName' => 'Leaving Organizer',
            'bio' => 'public bio',
            'email' => 'public@example.test',
            'phone' => '+2348000000000',
            'isPublic' => true, 'emailPublic' => true, 'phonePublic' => true,
        ]);
        $apiKey = ApiKey::factory()->for($organizer)->create();
        $webhook = Webhook::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'active',
        ]);
        DB::table('newsletter_subscribers')->insert([
            'email' => 'leaving@example.test',
            'created_at' => now(), 'updated_at' => now(),
        ]);
        DB::table('accessibility_preferences')->insert([
            'id' => (string) Str::uuid(),
            'user_id' => $user->id, 'created_at' => now(), 'updated_at' => now(),
        ]);
        DB::table('localization_preferences')->insert([
            'id' => (string) Str::uuid(),
            'user_id' => $user->id, 'created_at' => now(), 'updated_at' => now(),
        ]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->subDays(2), 'end_datetime' => now()->subDay(),
        ]);
        DB::table('analytics_sales_timeline')->insert([
            'id' => (string) Str::uuid(),
            'event_id' => $event->id,
            'ticket_tier_id' => TicketTier::factory()->create(['event_id' => $event->id])->id,
            'sale_timestamp' => now(),
            'quantity' => 1, 'unit_price' => 100, 'total_amount' => 100,
            'buyer_email' => 'leaving@example.test',
            'created_at' => now(),
        ]);

        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/users/me', ['password' => 'password123'])
            ->assertOk();

        $freshOrganizer = $organizer->fresh();
        $this->assertFalse((bool) $freshOrganizer->isPublic);
        $this->assertFalse((bool) $freshOrganizer->emailPublic);
        $this->assertFalse((bool) $freshOrganizer->phonePublic);
        $this->assertSame('Deleted organizer', $freshOrganizer->displayName);
        $this->assertNull($freshOrganizer->email);
        $this->assertNull($freshOrganizer->phone);
        $this->assertNull($freshOrganizer->bio);

        $this->assertNotNull($apiKey->fresh()->revoked_at);
        $this->assertSame('disabled', $webhook->fresh()->status);
        $this->assertDatabaseMissing('newsletter_subscribers', ['email' => 'leaving@example.test']);
        $this->assertDatabaseMissing('accessibility_preferences', ['user_id' => $user->id]);
        $this->assertDatabaseMissing('localization_preferences', ['user_id' => $user->id]);
        $this->assertDatabaseMissing('analytics_sales_timeline', ['buyer_email' => 'leaving@example.test']);

        $freshUser = $user->fresh();
        $this->assertSame('deleted', $freshUser->status);
        $this->assertSame(0, $freshUser->roles()->count());
        $this->assertSame(0, $freshUser->permissions()->count());
        // role column demoted to attendee (the saving hook refills
        // role_id from it); no privilege source remains.
        $this->assertSame('attendee', $freshUser->role);
        $this->assertFalse($freshUser->isAdmin());

        // Public profile no longer serves the deleted organizer.
        $this->getJson('/api/organizers/'.$organizer->id)->assertNotFound();
    }

    // ── #22 events:read API key shaping ───────────────────────────

    public function test_events_read_api_key_gets_no_private_organizer_or_moderation_fields(): void
    {
        $seed = $this->seedEvent();
        $seed['organizer']->forceFill([
            'email' => 'private@example.test',
            'phone' => '+2348111111111',
            'emailPublic' => false, 'phonePublic' => false,
            'commissionRate' => 17.5,
            'paymentDefault' => 'paystack',
        ])->save();
        $seed['event']->forceFill([
            'flag_reason' => 'suspected fraud',
            'moderation_reason' => 'internal note',
            'moderated_by' => $seed['owner']->id,
        ])->save();

        $prefix = 'ek_test_'.Str::random(8);
        $rawKey = $prefix.'|'.Str::random(32);
        ApiKey::factory()->for($seed['organizer'])->create([
            'key_prefix' => $prefix,
            'hashed_key' => Hash::make($rawKey),
            'key_hash_index' => hash('sha256', $rawKey),
            'scopes' => ['events:read'],
        ]);

        $response = $this->withToken($rawKey)->getJson('/api/v1/events')->assertOk();
        $event = $response->json('data.0');
        $this->assertNotNull($event);
        foreach (['flag_reason', 'flag_date', 'moderated_by', 'moderated_at', 'moderation_reason'] as $field) {
            $this->assertArrayNotHasKey($field, $event, "moderation field {$field} leaked");
        }
        $organizer = $event['organizer'] ?? [];
        foreach (['email', 'phone', 'paymentDefault', 'commissionRate', 'notificationPreferences'] as $field) {
            $this->assertArrayNotHasKey($field, $organizer, "private organizer field {$field} leaked");
        }
        $this->assertStringNotContainsString('private@example.test', $response->getContent());
    }

    // ── #23 refund policy approval default ────────────────────────

    public function test_refund_policy_defaults_to_requiring_approval_and_backfill_fixes_legacy(): void
    {
        $seed = $this->seedEvent();

        // Model default: new policy without explicit opt-out.
        $policy = RefundPolicy::create([
            'event_id' => $seed['event']->id,
            'organizer_id' => $seed['organizer']->id,
        ]);
        $this->assertTrue((bool) $policy->fresh()->requires_approval);

        // Legacy shape (false + no threshold) inserted raw, as the
        // 2026_07_22 migration left pre-existing policies.
        $legacyId = (string) Str::uuid();
        $boundedId = (string) Str::uuid();
        foreach ([[$legacyId, null], [$boundedId, 5000]] as [$id, $threshold]) {
            // refund_policies.event_id is unique: one policy per event.
            $policyEvent = Event::factory()->create([
                'organizer_id' => $seed['organizer']->id,
            ]);
            DB::table('refund_policies')->insert([
                'id' => $id,
                'event_id' => $policyEvent->id,
                'organizer_id' => $seed['organizer']->id,
                'requires_approval' => false,
                'auto_approve_threshold' => $threshold,
                'created_at' => now(), 'updated_at' => now(),
            ]);
        }

        $migration = require database_path(
            'migrations/2026_12_31_000016_security_audit_16_30_refund_policy_approval_default.php'
        );
        $migration->up();

        $this->assertTrue((bool) DB::table('refund_policies')->where('id', $legacyId)->value('requires_approval'));
        // Deliberate bounded auto-approval is untouched.
        $this->assertFalse((bool) DB::table('refund_policies')->where('id', $boundedId)->value('requires_approval'));
    }

    // ── #27 GraphQL alias/fragment amplification ──────────────────

    public function test_graphql_alias_and_fragment_amplification_is_rejected(): void
    {
        $organizer = Organizer::factory()->create();
        $prefix = 'ek_gql_'.Str::random(8);
        $rawKey = $prefix.'|'.Str::random(32);
        ApiKey::factory()->for($organizer)->create([
            'key_prefix' => $prefix,
            'hashed_key' => Hash::make($rawKey),
            'key_hash_index' => hash('sha256', $rawKey),
            'scopes' => ['events:read'],
        ]);

        // Normal query still works.
        $this->withToken($rawKey)
            ->postJson('/graphql', ['query' => '{ events(first: 100) { id title } }'])
            ->assertOk()
            ->assertJsonStructure(['data' => ['events']]);

        // 20 aliases of a max-size list: previously each resolver
        // measured only its own field and all 20 resolved.
        $aliases = implode(' ', array_map(
            fn ($i) => "a{$i}: events(first: 100) { id title }",
            range(1, 20)
        ));
        $response = $this->withToken($rawKey)
            ->postJson('/graphql', ['query' => "{ {$aliases} }"])
            ->assertOk();
        $this->assertStringContainsString(
            'complexity',
            strtolower(json_encode($response->json('errors') ?? []))
        );

        // Fragment-wrapped repetition is expanded and charged.
        $fragmentQuery = '{ ...F ...F ...F ...F ...F ...F ...F ...F ...F ...F ...F } '
            .'fragment F on Query { events(first: 100) { id title } }';
        $response = $this->withToken($rawKey)
            ->postJson('/graphql', ['query' => $fragmentQuery])
            ->assertOk();
        $this->assertStringContainsString(
            'complexity',
            strtolower(json_encode($response->json('errors') ?? []))
        );
    }

    // ── #28 superadmin bootstrap requires env-named account ───────

    public function test_bootstrap_superadmin_requires_env_named_admin(): void
    {
        $admin = $this->makeUser('admin', ['email' => 'earliest@example.test']);
        Role::firstOrCreate(['name' => 'superadmin'], ['description' => 'x', 'isSystemRole' => true]);

        $migration = require database_path(
            'migrations/2026_12_19_000001_admin_console_hardening.php'
        );
        $method = new \ReflectionMethod($migration, 'bootstrapSuperAdmin');
        $method->setAccessible(true);

        // No env naming: earliest admin is NOT promoted.
        unset($_SERVER['BOOTSTRAP_SUPERADMIN_EMAIL'], $_ENV['BOOTSTRAP_SUPERADMIN_EMAIL']);
        putenv('BOOTSTRAP_SUPERADMIN_EMAIL');
        $method->invoke($migration);
        $this->assertFalse($admin->fresh()->isSuperAdmin());

        // Env-named account is promoted.
        $_SERVER['BOOTSTRAP_SUPERADMIN_EMAIL'] = 'earliest@example.test';
        $_ENV['BOOTSTRAP_SUPERADMIN_EMAIL'] = 'earliest@example.test';
        try {
            $method->invoke($migration);
            $this->assertTrue($admin->fresh()->isSuperAdmin());
        } finally {
            unset($_SERVER['BOOTSTRAP_SUPERADMIN_EMAIL'], $_ENV['BOOTSTRAP_SUPERADMIN_EMAIL']);
        }
    }

    // ── #30 admin:create password prompt ──────────────────────────

    public function test_admin_create_reads_password_from_hidden_prompt_not_argv(): void
    {
        $this->artisan('admin:create', ['name' => 'Boss', 'email' => 'boss2@example.test'])
            ->expectsQuestion('Admin password', 'prompt-password-123')
            ->expectsQuestion('Confirm admin password', 'prompt-password-123')
            ->assertExitCode(0);
        $user = User::where('email', 'boss2@example.test')->first();
        $this->assertNotNull($user);
        $this->assertTrue(Hash::check('prompt-password-123', $user->passwordHash));
        $this->assertTrue($user->isSuperAdmin());

        // Mismatched confirmation creates nothing.
        $this->artisan('admin:create', ['name' => 'Nope', 'email' => 'nope@example.test'])
            ->expectsQuestion('Admin password', 'prompt-password-123')
            ->expectsQuestion('Confirm admin password', 'different-password')
            ->assertExitCode(1);
        $this->assertDatabaseMissing('users', ['email' => 'nope@example.test']);
    }
}

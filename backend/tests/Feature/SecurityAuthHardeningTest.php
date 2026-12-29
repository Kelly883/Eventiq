<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Models\ApiKey;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\PasswordResetToken;
use App\Models\Role;
use App\Models\Session;
use App\Models\TicketTier;
use App\Models\User;
use App\Support\Totp;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Regression suite for the 2026-12-29 auth pentest fixes:
 * forged session cookie, 2FA password/replay/revocation, reset
 * token invalidation, login total limiter, API key expiry and
 * demotion eligibility, OptionalBearer account checks, and
 * check-in idempotency scoping.
 */
class SecurityAuthHardeningTest extends TestCase
{
    use RefreshDatabase;

    private const PASSWORD = 'secret-password-123';

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['venue-manual-check-in', 'organizer-public', 'developer-portal',
            'developer-portal-create', 'public-api'] as $name) {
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
            'passwordHash' => Hash::make(self::PASSWORD),
        ], $attrs));
        $user->roles()->syncWithoutDetaching([$roleModel->id]);

        return $user->fresh();
    }

    private function bearerFor(User $user): string
    {
        $plain = Str::random(64);
        Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plain),
            'expiresAt' => now()->addDays(7),
            'lastActivityAt' => now(),
        ]);

        return $plain;
    }

    // ── 1. Forged unsigned session cookie ──────────────────────────

    public function test_forged_session_cookie_does_not_authenticate(): void
    {
        $victim = $this->makeUser('admin');
        // Hand-crafted cookie-driver session payload naming the
        // victim, exactly the pre-fix bypass shape.
        $payload = serialize([
            '_token' => Str::random(40),
            'login_web_'.sha1(\Illuminate\Auth\SessionGuard::class) => $victim->id,
        ]);
        $forged = json_encode(['data' => $payload, 'expires' => time() + 3600]);
        $cookieName = (string) config('session.cookie');

        $this->withCookie($cookieName, $forged)
            ->getJson('/api/auth/me')->assertUnauthorized();
        // Even spoofing a stateful frontend origin must not help:
        // the cookie is not validly encrypted.
        $this->withCookie($cookieName, $forged)
            ->withHeaders(['Origin' => 'http://localhost:3000', 'Referer' => 'http://localhost:3000/'])
            ->getJson('/api/auth/me')->assertUnauthorized();
    }

    public function test_session_and_sanctum_config_defaults_are_safe(): void
    {
        $saved = [];
        foreach (['SESSION_ENCRYPT', 'SESSION_DRIVER'] as $key) {
            $saved[$key] = [$_SERVER[$key] ?? null, $_ENV[$key] ?? null];
            unset($_SERVER[$key], $_ENV[$key]);
        }
        try {
            $session = require config_path('session.php');
            $this->assertTrue($session['encrypt']);
        } finally {
            foreach ($saved as $key => [$server, $env]) {
                if ($server !== null) {
                    $_SERVER[$key] = $server;
                }
                if ($env !== null) {
                    $_ENV[$key] = $env;
                }
            }
        }
        $this->assertSame([], config('sanctum.guard'));
        // No unconditional StartSession in the api group.
        $bootstrap = file_get_contents(base_path('bootstrap/app.php'));
        $this->assertStringNotContainsString(
            'EnsureFrontendRequestsAreStateful::class,'."\n            \\Illuminate\\Session\\Middleware\\StartSession::class,",
            $bootstrap
        );
    }

    public function test_legit_bearer_and_pat_still_work_and_logout_without_session(): void
    {
        $user = $this->makeUser();
        $bearer = $this->bearerFor($user);
        $this->withToken($bearer)->getJson('/api/auth/me')
            ->assertOk()->assertJsonPath('id', $user->id);
        // Cart + logout must not 500 without a started session.
        $this->withToken($bearer)->getJson('/api/cart')->assertOk();
        $this->withToken($bearer)->postJson('/api/auth/logout')->assertOk();
        $this->withToken($bearer)->getJson('/api/auth/me')->assertUnauthorized();

        $pat = $user->createToken('test')->plainTextToken;
        $this->withToken($pat)->getJson('/api/auth/me')
            ->assertOk()->assertJsonPath('id', $user->id);
    }

    public function test_public_organizer_profile_hides_owner_user_id(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $owner->id, 'userId' => $owner->id, 'isPublic' => true,
        ]);
        $response = $this->getJson("/api/organizers/{$organizer->id}")->assertOk();
        $this->assertArrayNotHasKey('userId', $response->json('data'));
        $this->assertArrayNotHasKey('user_id', $response->json('data'));
        $this->assertStringNotContainsString($owner->id, $response->getContent());
    }

    // ── 2+3. 2FA password, revocation, replay, atomic recovery ────

    public function test_two_factor_setup_confirm_require_password_and_revoke_others(): void
    {
        $admin = $this->makeUser('admin');
        $current = $this->bearerFor($admin);
        $other = $this->bearerFor($admin);
        $otherPat = $admin->createToken('other')->plainTextToken;

        // No password / wrong password: setup refused.
        $this->withToken($current)->postJson('/api/auth/2fa/setup')->assertStatus(422);
        $this->withToken($current)->postJson('/api/auth/2fa/setup', ['password' => 'wrong'])
            ->assertStatus(422);
        $setup = $this->withToken($current)
            ->postJson('/api/auth/2fa/setup', ['password' => self::PASSWORD])->assertOk();
        $secret = $setup->json('secret');

        $this->withToken($current)->postJson('/api/auth/2fa/confirm', [
            'code' => Totp::code($secret),
        ])->assertStatus(422);
        $this->withToken($current)->postJson('/api/auth/2fa/confirm', [
            'password' => 'wrong', 'code' => Totp::code($secret),
        ])->assertStatus(422);

        $this->withToken($current)->postJson('/api/auth/2fa/confirm', [
            'password' => self::PASSWORD, 'code' => Totp::code($secret),
        ])->assertOk();

        // Other session + PAT revoked; current session survives.
        $this->withToken($other)->getJson('/api/auth/me')->assertUnauthorized();
        $this->withToken($otherPat)->getJson('/api/auth/me')->assertUnauthorized();
        $this->withToken($current)->getJson('/api/auth/me')->assertOk();

        // Disable also revokes other credentials issued meanwhile.
        $other2 = $this->bearerFor($admin);
        $this->withToken($current)->postJson('/api/auth/2fa/disable', [
            'password' => self::PASSWORD, 'code' => Totp::code($secret, time() + 30),
        ])->assertOk();
        $this->withToken($other2)->getJson('/api/auth/me')->assertUnauthorized();
        $this->withToken($current)->getJson('/api/auth/me')->assertOk();
    }

    public function test_totp_replay_and_recovery_single_use(): void
    {
        $admin = $this->makeUser('admin');
        $secret = Totp::generateSecret();
        $admin->beginTwoFactorSetup($secret);
        $recovery = ['AAAAA-BBBBB', 'CCCCC-DDDDD'];
        $this->assertTrue($admin->confirmTwoFactorSetup(Totp::code($secret), $recovery));
        // Confirming code cannot be replayed as a login code, and
        // confirm cannot run twice.
        $this->assertFalse($admin->fresh()->verifyTwoFactorCode(Totp::code($secret)));
        $this->assertFalse($admin->fresh()->confirmTwoFactorSetup(Totp::code($secret, time() + 30), $recovery));

        $next = Totp::code($secret, time() + 30);
        $this->assertTrue($admin->fresh()->verifyTwoFactorCode($next));
        $this->assertFalse($admin->fresh()->verifyTwoFactorCode($next), 'same step replayed');

        $this->assertTrue($admin->fresh()->verifyTwoFactorCode('AAAAA-BBBBB'));
        $this->assertFalse($admin->fresh()->verifyTwoFactorCode('AAAAA-BBBBB'), 'recovery reused');
        $this->assertSame(1, count($admin->fresh()->getTwoFactorRecoveryCodes()));
    }

    // ── 4. Reset tokens invalidated on password/email change ──────

    private function resetTokenFor(User $user): PasswordResetToken
    {
        return PasswordResetToken::create([
            'userId' => $user->id,
            'token' => Hash::make('plain-reset-token'),
            'token_hash' => hash('sha256', 'plain-reset-token'),
            'expiresAt' => now()->addHour(),
        ]);
    }

    public function test_reset_token_invalidated_on_password_change(): void
    {
        $user = $this->makeUser();
        $token = $this->resetTokenFor($user);
        $this->withToken($this->bearerFor($user))->postJson('/api/users/me/password', [
            'current_password' => self::PASSWORD,
            'password' => 'new-password-456',
            'password_confirmation' => 'new-password-456',
        ])->assertOk();
        $this->assertNotNull($token->fresh()->usedAt);
        $this->postJson('/api/auth/reset-password/validate', ['token' => 'plain-reset-token'])
            ->assertOk()->assertJsonPath('valid', false);
    }

    public function test_reset_token_invalidated_on_email_change(): void
    {
        $user = $this->makeUser();
        $token = $this->resetTokenFor($user);
        // Direct model change (admin/anonymisation paths included).
        $user->forceFill(['email' => 'moved@example.test'])->save();
        $this->assertNotNull($token->fresh()->usedAt);
    }

    // ── 5. Login total-attempt limiter ─────────────────────────────

    public function test_login_total_attempt_limiter_counts_non_failure_outcomes(): void
    {
        $admin = $this->makeUser('admin');
        $secret = Totp::generateSecret();
        $admin->beginTwoFactorSetup($secret);
        $this->assertTrue($admin->confirmTwoFactorSetup(Totp::code($secret), ['AAAAA-BBBBB']));

        // Correct password, missing 2FA code => 428 every time;
        // the failure limiter never trips, the total one must.
        for ($i = 0; $i < 20; $i++) {
            $this->postJson('/api/auth/login', [
                'email' => $admin->email, 'password' => self::PASSWORD,
            ])->assertStatus(428);
        }
        $this->postJson('/api/auth/login', [
            'email' => $admin->email, 'password' => self::PASSWORD,
        ])->assertStatus(429);
    }

    // ── 6. API key expiry + demotion eligibility ──────────────────

    public function test_api_key_default_and_max_expiry(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);

        [$key] = ApiKey::createKey('k', (string) $organizer->id, ['events:read']);
        $this->assertNotNull($key->expires_at);
        $this->assertTrue($key->expires_at->between(now()->addDays(89), now()->addDays(91)));

        $this->expectException(\Illuminate\Validation\ValidationException::class);
        ApiKey::createKey('k2', (string) $organizer->id, ['events:read'], now()->addDays(366));
    }

    public function test_api_key_legacy_no_expiry_dies_at_max_lifetime(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);
        [$key, $raw] = ApiKey::createKey('k', (string) $organizer->id, ['events:read']);
        DB::table('api_keys')->where('id', $key->id)->update([
            'expires_at' => null, 'created_at' => now()->subDays(366),
        ]);
        $this->assertFalse($key->fresh()->isActive());
        $this->assertNull(ApiKey::findByRawKey($raw));
    }

    public function test_api_key_dies_on_owner_demotion(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);
        [, $raw] = ApiKey::createKey('k', (string) $organizer->id, ['events:read']);
        $this->withToken($raw)->getJson('/api/v1/events')->assertOk();

        // Demote: role column + role_id + pivot all to attendee;
        // the organizer row remains (historical records).
        $attendee = Role::firstOrCreate(['name' => 'attendee'], ['description' => 'attendee']);
        $owner->roles()->sync([$attendee->id]);
        $owner->forceFill(['role' => 'attendee', 'role_id' => $attendee->id])->save();

        $this->withToken($raw)->getJson('/api/v1/events')->assertUnauthorized();
    }

    // ── 7. OptionalBearer account checks ───────────────────────────

    public function test_optional_bearer_treats_ineligible_pat_owner_as_guest(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $owner->id, 'userId' => $owner->id, 'isPublic' => true,
        ]);
        // Owner viewing own profile: isOwner true while eligible.
        $pat = $owner->createToken('t')->plainTextToken;
        $this->withToken($pat)->getJson("/api/organizers/{$organizer->id}")
            ->assertOk()->assertJsonPath('data.isOwner', true);

        $owner->forceFill(['status' => 'suspended'])->save();
        // Fresh request in production re-resolves the guard user;
        // the test app instance caches it across calls.
        \Illuminate\Support\Facades\Auth::forgetGuards();
        $this->withToken($pat)->getJson("/api/organizers/{$organizer->id}")
            ->assertOk()->assertJsonPath('data.isOwner', false);

        $owner->forceFill(['status' => 'active', 'must_change_password' => true])->save();
        \Illuminate\Support\Facades\Auth::forgetGuards();
        $this->withToken($pat)->getJson("/api/organizers/{$organizer->id}")
            ->assertOk()->assertJsonPath('data.isOwner', false);
    }

    // ── 8. Check-in idempotency scoping ────────────────────────────

    /** @return array{owner:User,event:Event,tier:TicketTier,staff:User,staff2:User} */
    private function seedEvent(): array
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(7),
            'end_datetime' => now()->addDays(7)->addHours(4),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'quantity' => 100, 'sold_count' => 0, 'price' => 15000,
        ]);
        $staff = $this->makeUser('venue_staff');
        $staff2 = $this->makeUser('venue_staff');
        $event->venueStaff()->attach([$staff->id, $staff2->id]);

        return compact('owner', 'event', 'tier', 'staff', 'staff2');
    }

    private function seedTicket(array $seed): Ticket
    {
        $buyer = $this->makeUser();
        $order = Order::create([
            'user_id' => $buyer->id, 'event_id' => $seed['event']->id,
            'total_amount' => 15000, 'currency' => 'NGN', 'status' => 'completed',
            'payment_gateway' => 'paystack', 'payment_intent_id' => 'pi_'.Str::uuid(),
        ]);

        return Ticket::factory()->create([
            'user_id' => $buyer->id, 'event_id' => $seed['event']->id,
            'ticket_tier_id' => $seed['tier']->id, 'order_id' => $order->id,
            'status' => 'valid', 'ticket_id' => 'TCK-'.Str::uuid(),
            'attendee_name' => $buyer->name, 'attendee_email' => $buyer->email,
        ]);
    }

    public function test_check_in_idempotency_scoped_to_actor_event_ticket(): void
    {
        $seed = $this->seedEvent();
        $ticketA = $this->seedTicket($seed);
        $ticketB = $this->seedTicket($seed);
        $body = fn (Ticket $t, string $mutation) => [
            'ticket_code' => $t->ticket_id,
            'event_id' => $seed['event']->id,
            'scanned_at' => now()->toIso8601String(),
            'client_mutation_id' => $mutation,
        ];

        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in', $body($ticketA, 'mut-shared'))
            ->assertOk()->assertJsonPath('success', true);
        // Same actor/event/ticket/mutation: idempotent replay.
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in', $body($ticketA, 'mut-shared'))
            ->assertOk()->assertJsonPath('is_duplicate', true);
        // Same actor, same mutation, different ticket: conflict,
        // and ticket B is NOT checked in by the replay.
        $this->actingAs($seed['staff'], 'sanctum')
            ->postJson('/api/venue/check-in', $body($ticketB, 'mut-shared'))
            ->assertStatus(409)->assertJsonPath('reason', 'idempotency_conflict');
        $this->assertSame('valid', $ticketB->fresh()->status);
        // Different actor, same mutation id, ticket B: a distinct
        // operation — succeeds on its own merits, no false replay
        // of staff's check-in and no leaked ticket A id.
        $response = $this->actingAs($seed['staff2'], 'sanctum')
            ->postJson('/api/venue/check-in', $body($ticketB, 'mut-shared'))
            ->assertOk()->assertJsonPath('success', true);
        $this->assertSame((string) $ticketB->id, (string) $response->json('ticket_id'));
        $this->assertSame('checked_in', $ticketB->fresh()->status);
    }
}

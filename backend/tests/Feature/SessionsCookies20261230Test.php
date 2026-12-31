<?php

namespace Tests\Feature;

use App\Models\Session;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;
use Laravel\Sanctum\PersonalAccessToken;
use Tests\TestCase;

/**
 * Sessions/cookies hardening regressions (2026-12-30):
 * PAT credential-freshness + abilities, CreateAdminUser rotation,
 * login re-fetch race, REQUIRE_ADMIN_2FA backend enforcement, dead
 * ValidateSessionToken removal, password-change absolute-cap
 * preservation, logout-always-revokes, fail-closed config.
 */
class SessionsCookies20261230Test extends TestCase
{
    use RefreshDatabase;

    private function makeUser(array $attrs = []): User
    {
        $role = $attrs['role'] ?? 'attendee';
        unset($attrs['role']);
        $user = User::factory()->make(array_merge([
            'passwordHash' => Hash::make('password123'),
        ], $attrs));
        $user->forceFill(['role' => $role])->save();

        return $user->fresh();
    }

    /** @return array{0: Session, 1: string} */
    private function makeSession(User $user, array $attrs = []): array
    {
        $plain = Str::random(64);
        $session = Session::create(array_merge([
            'userId' => $user->id,
            'token' => hash('sha256', $plain),
            'expiresAt' => now()->addDays(7),
            'lastActivityAt' => now(),
            'createdAt' => now(),
        ], $attrs));

        return [$session, $plain];
    }

    private function backdatePat(string $plainTextToken, $when): void
    {
        $id = Str::before($plainTextToken, '|');
        DB::table('personal_access_tokens')->where('id', $id)
            ->update(['created_at' => $when, 'updated_at' => $when]);
    }

    // ── 1. PAT freshness + abilities ─────────────────────────────

    public function test_pat_created_before_password_change_is_rejected(): void
    {
        $user = $this->makeUser(['password_changed_at' => now()]);
        $stale = $user->createToken('old')->plainTextToken;
        $this->backdatePat($stale, now()->subHour());
        $this->withToken($stale)->getJson('/api/auth/me')->assertUnauthorized();

        // Fresh unscoped (admin-cli shape) PAT keeps working.
        $fresh = $user->createToken('admin-cli')->plainTextToken;
        $this->withToken($fresh)->getJson('/api/auth/me')->assertOk();
    }

    public function test_scoped_pat_is_rejected_on_user_routes(): void
    {
        $user = $this->makeUser();
        $scoped = $user->createToken('scoped', ['events:read'])->plainTextToken;
        $this->withToken($scoped)->getJson('/api/auth/me')->assertForbidden();
        $this->withToken($scoped)->getJson('/api/users/me/profile')->assertForbidden();

        $unscoped = $user->createToken('admin-cli', ['*'])->plainTextToken;
        $this->withToken($unscoped)->getJson('/api/auth/me')->assertOk();
    }

    public function test_sanctum_branch_custom_session_password_freshness(): void
    {
        $user = $this->makeUser(['password_changed_at' => now()]);
        [, $stalePlain] = $this->makeSession($user, ['createdAt' => now()->subHour()]);
        // actingAs puts the request on the Sanctum branch with a
        // custom-session bearer <redacted> header.
        $this->actingAs($user, 'sanctum')->withToken($stalePlain)
            ->getJson('/api/auth/me')->assertUnauthorized();

        [, $exemptPlain] = $this->makeSession($user, [
            'createdAt' => now()->subDays(2),
            'credential_validated_at' => now(),
        ]);
        $this->actingAs($user, 'sanctum')->withToken($exemptPlain)
            ->getJson('/api/auth/me')->assertOk();
    }

    // ── 2. CreateAdminUser ───────────────────────────────────────

    public function test_create_admin_rotates_existing_user_and_revokes_credentials(): void
    {
        $user = $this->makeUser(['email' => 'boss@example.test']);
        [$session] = $this->makeSession($user);
        $oldPat = $user->createToken('admin-cli')->plainTextToken;

        // Audit 2026-12-30 #30: password via hidden prompt, never
        // argv. Run the command directly with an input stream so
        // the issued token can be captured from real output.
        $command = app(\App\Console\Commands\CreateAdminUser::class);
        $command->setLaravel(app());
        $stream = fopen('php://temp', 'r+');
        fwrite($stream, "new-password-456\nnew-password-456\n");
        rewind($stream);
        $input = new \Symfony\Component\Console\Input\ArrayInput([
            'name' => 'Boss', 'email' => 'boss@example.test',
        ]);
        $input->setStream($stream);
        $input->setInteractive(true);
        $buffer = new \Symfony\Component\Console\Output\BufferedOutput();
        $exit = $command->run($input, $buffer);
        $output = $buffer->fetch();
        $this->assertSame(0, $exit, $output);

        $fresh = $user->fresh();
        $this->assertNotNull($fresh->password_changed_at);
        $this->assertTrue(Hash::check('new-password-456', $fresh->passwordHash));
        $this->assertNotNull($session->fresh()->revokedAt);
        $this->assertSame(0, PersonalAccessToken::where('tokenable_id', $user->id)
            ->where('id', Str::before($oldPat, '|'))->count());

        // The newly issued token works (created at/after the stamp).
        $this->assertMatchesRegularExpression('/Bearer <redacted>: (\S+)/', $output);
        preg_match('/Bearer <redacted>: (\S+)/', $output, $m);
        $this->withToken($m[1])->getJson('/api/auth/me')->assertOk();
    }

    public function test_create_admin_refuses_to_reactivate_deleted_account(): void
    {
        $user = $this->makeUser(['email' => 'gone@example.test', 'status' => 'deleted']);
        $hashBefore = $user->passwordHash;

        $exit = Artisan::call('admin:create', [
            'name' => 'Ghost', 'email' => 'gone@example.test',
        ]);

        $this->assertNotSame(0, $exit);
        $fresh = $user->fresh();
        $this->assertSame('deleted', $fresh->status);
        $this->assertSame($hashBefore, $fresh->passwordHash);
        $this->assertSame(0, PersonalAccessToken::where('tokenable_id', $user->id)->count());
    }

    // ── 3. Login re-fetch race ───────────────────────────────────

    public function test_login_aborts_when_credential_changes_during_login(): void
    {
        $user = $this->makeUser(['email' => 'race@example.test']);
        $mutated = false;
        // Simulate a concurrent password rotation landing after the
        // login lookup/verification but before session issuance:
        // mutate the row directly (no model events) on first
        // retrieval of this user inside the login request.
        User::retrieved(function (User $retrieved) use ($user, &$mutated) {
            if (! $mutated && (string) $retrieved->id === (string) $user->id) {
                $mutated = true;
                DB::table('users')->where('id', $user->id)->update([
                    'passwordHash' => Hash::make('rotated-password-789'),
                    'password_changed_at' => now(),
                ]);
            }
        });

        $this->postJson('/api/auth/login', [
            'email' => 'race@example.test', 'password' => 'password123',
        ])->assertUnauthorized();

        $this->assertTrue($mutated);
        $this->assertSame(0, Session::where('userId', $user->id)->count());
    }

    public function test_login_still_issues_session_when_nothing_changes(): void
    {
        $user = $this->makeUser(['email' => 'fine@example.test']);
        $response = $this->postJson('/api/auth/login', [
            'email' => 'fine@example.test', 'password' => 'password123',
        ])->assertOk();
        $this->withToken($response->json('token'))->getJson('/api/auth/me')->assertOk();
        $this->assertNotNull(Session::where('userId', $user->id)->first()->credential_validated_at);
    }

    // ── 4. REQUIRE_ADMIN_2FA backend enforcement ─────────────────

    public function test_unenrolled_admin_blocked_except_me_logout_and_2fa_flow(): void
    {
        config(['security.require_admin_2fa' => true, 'setup.require_admin_2fa' => false]);
        $admin = $this->makeUser(['role' => 'admin']);
        [$session, $plain] = $this->makeSession($admin);

        $this->withToken($plain)->getJson('/api/auth/me')->assertOk();
        $this->withToken($plain)->getJson('/api/users/me/profile')
            ->assertForbidden()->assertJsonPath('two_factor_setup_required', true);
        $this->withToken($plain)->getJson('/api/auth/2fa/status')
            ->assertOk()->assertJsonPath('required', true)->assertJsonPath('enabled', false);
        $this->withToken($plain)->postJson('/api/auth/2fa/setup', ['password' => 'password123'])
            ->assertOk();
        $this->withToken($plain)->postJson('/api/auth/logout')->assertOk();
        $this->assertNotNull($session->fresh()->revokedAt);
    }

    public function test_2fa_gate_reads_legacy_setup_key_and_spares_enrolled_and_non_admin(): void
    {
        // Legacy setup key alone must also enable (unified reading).
        config(['security.require_admin_2fa' => false, 'setup.require_admin_2fa' => true]);

        $admin = $this->makeUser(['role' => 'superadmin']);
        [, $plain] = $this->makeSession($admin);
        $this->withToken($plain)->getJson('/api/users/me/profile')->assertForbidden();

        $enrolled = $this->makeUser(['role' => 'admin']);
        $enrolled->forceFill([
            'two_factor_secret' => \Illuminate\Support\Facades\Crypt::encryptString('JBSWY3DPEHPK3PXP'),
            'two_factor_confirmed_at' => now(),
        ])->save();
        [, $enrolledPlain] = $this->makeSession($enrolled->fresh());
        $this->withToken($enrolledPlain)->getJson('/api/users/me/profile')->assertOk();

        $attendee = $this->makeUser();
        [, $attendeePlain] = $this->makeSession($attendee);
        $this->withToken($attendeePlain)->getJson('/api/users/me/profile')->assertOk();
    }

    public function test_must_change_and_2fa_gates_do_not_deadlock(): void
    {
        config(['security.require_admin_2fa' => true]);
        $admin = $this->makeUser(['role' => 'admin', 'must_change_password' => true]);
        [, $plain] = $this->makeSession($admin);

        // Both resolution paths stay reachable.
        $this->withToken($plain)->postJson('/api/auth/2fa/setup', ['password' => 'password123'])
            ->assertOk();
        $this->withToken($plain)->postJson('/api/users/me/password', [
            'current_password' => 'password123',
            'password' => 'new-password-456',
            'password_confirmation' => 'new-password-456',
        ])->assertOk();
    }

    // ── 5. Dead middleware removed ───────────────────────────────

    public function test_validate_session_token_middleware_is_deleted(): void
    {
        $this->assertFileDoesNotExist(app_path('Http/Middleware/ValidateSessionToken.php'));
        $bootstrap = file_get_contents(base_path('bootstrap/app.php'));
        $this->assertStringNotContainsString('ValidateSessionToken', $bootstrap);
        $this->assertStringNotContainsString("'session.auth'", $bootstrap);
    }

    // ── 6. Password change preserves absolute cap ────────────────

    public function test_password_change_keeps_session_without_moving_created_at(): void
    {
        $user = $this->makeUser();
        $createdAt = now()->subDays(6);
        [$session, $plain] = $this->makeSession($user, [
            'createdAt' => $createdAt,
            'expiresAt' => $createdAt->copy()->addMinutes(10080), // createdAt + 7d cap
            'lastActivityAt' => now(),
        ]);

        $this->withToken($plain)->postJson('/api/users/me/password', [
            'current_password' => 'password123',
            'password' => 'new-password-456',
            'password_confirmation' => 'new-password-456',
        ])->assertOk();

        $fresh = $session->fresh();
        $this->assertSame(
            $createdAt->toDateTimeString(),
            $fresh->createdAt->toDateTimeString(),
            'createdAt (absolute-cap anchor) must not move on password change'
        );
        $this->assertNotNull($fresh->credential_validated_at);
        $this->assertNull($fresh->revokedAt);

        // Current session still authenticates, and activity sliding
        // never pushes expiry past createdAt + maxLifetime.
        $this->withToken($plain)->getJson('/api/auth/me')->assertOk();
        $this->assertTrue(
            $session->fresh()->expiresAt->lte($createdAt->copy()->addMinutes(10080)->addSecond())
        );
    }

    // ── 7. Logout always revokes ─────────────────────────────────

    public function test_logout_revokes_for_suspended_must_change_and_expired_sessions(): void
    {
        $cases = [
            'suspended' => [$this->makeUser(['status' => 'suspended']), []],
            'must_change' => [$this->makeUser(['must_change_password' => true]), []],
            'idle_expired' => [$this->makeUser(), ['lastActivityAt' => now()->subHours(2)]],
            'absolute_expired' => [$this->makeUser(), ['expiresAt' => now()->subMinute()]],
            'credential_stale' => [
                $this->makeUser(['password_changed_at' => now()]),
                ['createdAt' => now()->subHour()],
            ],
        ];
        foreach ($cases as $label => [$user, $attrs]) {
            [$session, $plain] = $this->makeSession($user, $attrs);
            $this->withToken($plain)->postJson('/api/auth/logout')
                ->assertOk()->assertJsonPath('message', 'Logged out successfully');
            $this->assertNotNull($session->fresh()->revokedAt, "logout must revoke: {$label}");
        }
    }

    public function test_logout_revokes_scoped_and_stale_pats(): void
    {
        $user = $this->makeUser(['password_changed_at' => now()]);
        $scoped = $user->createToken('scoped', ['events:read'])->plainTextToken;
        $this->withToken($scoped)->postJson('/api/auth/logout')->assertOk();
        $this->assertSame(0, PersonalAccessToken::where('id', Str::before($scoped, '|'))->count());

        $stale = $user->createToken('old')->plainTextToken;
        $this->backdatePat($stale, now()->subHour());
        $this->withToken($stale)->postJson('/api/auth/logout')->assertOk();
        $this->assertSame(0, PersonalAccessToken::where('id', Str::before($stale, '|'))->count());
    }

    public function test_logout_does_not_revoke_another_users_session(): void
    {
        $owner = $this->makeUser();
        [$ownerSession, $ownerPlain] = $this->makeSession($owner);
        $other = $this->makeUser();
        [, $otherPlain] = $this->makeSession($other);

        // Authenticated as $other, presenting own token: only own
        // session is revoked; the owner's stays live.
        $this->withToken($otherPlain)->postJson('/api/auth/logout')->assertOk();
        $this->assertNull($ownerSession->fresh()->revokedAt);
        $this->withToken($ownerPlain)->getJson('/api/auth/me')->assertOk();
    }

    // ── 8. Fail-closed config ────────────────────────────────────

    /** Run $fn with env overrides applied to $_SERVER/$_ENV/putenv. */
    private function withEnv(array $overrides, callable $fn): void
    {
        $saved = [];
        foreach ($overrides as $key => $value) {
            $saved[$key] = [$_SERVER[$key] ?? null, $_ENV[$key] ?? null, getenv($key)];
            if ($value === null) {
                unset($_SERVER[$key], $_ENV[$key]);
                putenv($key);
            } else {
                $_SERVER[$key] = $value;
                $_ENV[$key] = $value;
                putenv("{$key}={$value}");
            }
        }
        try {
            $fn();
        } finally {
            foreach ($saved as $key => [$server, $env, $put]) {
                $server === null ? $_SERVER[$key] = null : $_SERVER[$key] = $server;
                if ($server === null) {
                    unset($_SERVER[$key]);
                }
                if ($env === null) {
                    unset($_ENV[$key]);
                } else {
                    $_ENV[$key] = $env;
                }
                $put === false ? putenv($key) : putenv("{$key}={$put}");
            }
        }
    }

    public function test_production_forces_encrypt_and_secure_cookies(): void
    {
        $this->withEnv([
            'APP_ENV' => 'production',
            'SESSION_ENCRYPT' => 'false',
            'SESSION_SECURE_COOKIE' => 'false',
            'SESSION_SAME_SITE' => 'none',
        ], function () {
            $session = require config_path('session.php');
            $this->assertTrue($session['encrypt']);
            $this->assertTrue($session['secure']);
            $this->assertSame('none', $session['same_site']); // secure, so none allowed
        });
    }

    public function test_same_site_allow_list_and_none_requires_secure(): void
    {
        $this->withEnv([
            'APP_ENV' => 'local',
            'SESSION_SECURE_COOKIE' => 'false',
            'SESSION_SAME_SITE' => 'bogus',
        ], function () {
            $this->assertSame('lax', (require config_path('session.php'))['same_site']);
        });
        $this->withEnv([
            'APP_ENV' => 'local',
            'SESSION_SECURE_COOKIE' => 'false',
            'SESSION_SAME_SITE' => 'none',
        ], function () {
            $this->assertSame('lax', (require config_path('session.php'))['same_site']);
        });
        $this->withEnv([
            'APP_ENV' => 'local',
            'SESSION_SECURE_COOKIE' => 'true',
            'SESSION_SAME_SITE' => 'strict',
        ], function () {
            $session = require config_path('session.php');
            $this->assertSame('strict', $session['same_site']);
            $this->assertTrue($session['secure']);
        });
    }

    public function test_sanctum_lifetimes_clamped_to_minimums(): void
    {
        $this->withEnv([
            'SANCTUM_TOKEN_EXPIRATION' => '0',
            'SESSION_IDLE_TIMEOUT_MINUTES' => '0',
            'SESSION_REMEMBER_EXPIRATION_MINUTES' => '-5',
            'SESSION_REMEMBER_IDLE_TIMEOUT_MINUTES' => '1',
        ], function () {
            $sanctum = require config_path('sanctum.php');
            $this->assertSame(60, $sanctum['expiration']);
            $this->assertSame(5, $sanctum['idle_timeout']);
            $this->assertGreaterThanOrEqual($sanctum['expiration'], $sanctum['remember_expiration']);
            $this->assertGreaterThanOrEqual($sanctum['idle_timeout'], $sanctum['remember_idle_timeout']);
        });
    }

    public function test_env_example_documents_session_and_cors_names(): void
    {
        $example = file_get_contents(base_path('.env.example'));
        foreach (['SESSION_DRIVER=', 'SESSION_ENCRYPT=', 'CORS_ALLOWED_ORIGINS='] as $name) {
            $this->assertStringContainsString($name, $example);
        }
    }
}

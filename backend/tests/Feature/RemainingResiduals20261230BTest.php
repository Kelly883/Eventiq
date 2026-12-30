<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\PasswordResetToken;
use App\Models\Session;
use App\Models\User;
use App\Support\Totp;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Slice B residuals (2026-12-30): shared account-settings submit
 * paths must not use DB::transaction + lockForUpdate or Schema
 * introspection — that multi-statement shape aborts SQLSTATE
 * 25P02 on the Neon PgBouncer transaction-mode pooler. Single-use
 * semantics (reset token, email-change token, TOTP step, recovery
 * code) are conditional-claim UPDATEs instead.
 */
class RemainingResiduals20261230BTest extends TestCase
{
    use RefreshDatabase;

    private const PASSWORD = 'password123';

    private function makeUser(array $attrs = []): User
    {
        $user = User::factory()->make(array_merge([
            'passwordHash' => Hash::make(self::PASSWORD),
            'status' => 'active',
        ], $attrs));
        $user->forceFill(['role' => 'attendee'])->save();

        return $user->fresh();
    }

    /** @return array{0: Session, 1: string} */
    private function makeSession(User $user): array
    {
        $plain = Str::random(64);
        $session = Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plain),
            'expiresAt' => now()->addDays(7),
            'lastActivityAt' => now(),
            'createdAt' => now(),
        ]);

        return [$session, $plain];
    }

    /**
     * Run $fn capturing the query log; assert the captured shape
     * has no explicit transaction, no row lock, and no schema
     * introspection (information_schema / pg_catalog on Postgres,
     * sqlite_master / PRAGMA on SQLite).
     */
    private function assertAutocommitShape(callable $fn): mixed
    {
        DB::flushQueryLog();
        DB::enableQueryLog();
        try {
            $result = $fn();
        } finally {
            $queries = array_column(DB::getQueryLog(), 'query');
            DB::disableQueryLog();
        }
        foreach ($queries as $query) {
            $q = strtolower($query);
            // Sole exemption: HardenedAuditLog's target_name column
            // probe on audit inserts (shared trait, protects
            // hand-built partial schemas). Audit writes here are
            // best-effort and autocommit, so the probe cannot
            // poison a transaction; everything else must be clean.
            if (str_contains($q, 'audit_logs')
                && (str_contains($q, 'pragma') || str_contains($q, 'information_schema') || str_contains($q, 'sqlite_master') || str_contains($q, 'pg_catalog'))) {
                continue;
            }
            $this->assertStringNotContainsString('for update', $q, $query);
            $this->assertStringNotContainsString('information_schema', $q, $query);
            $this->assertStringNotContainsString('pg_catalog', $q, $query);
            $this->assertStringNotContainsString('sqlite_master', $q, $query);
            $this->assertStringNotContainsString('pragma', $q, $query);
            $this->assertDoesNotMatchRegularExpression('/^\s*begin\b/', $q, $query);
        }

        return $result;
    }

    public function test_two_factor_confirm_and_verify_are_conditional_claims(): void
    {
        $user = $this->makeUser();
        $secret = Totp::generateSecret();
        $this->assertTrue($user->beginTwoFactorSetup($secret));

        $recovery = ['AAAAA-BBBBB', 'CCCCC-DDDDD'];
        $confirmed = $this->assertAutocommitShape(
            fn () => $user->fresh()->confirmTwoFactorSetup(Totp::code($secret), $recovery)
        );
        $this->assertTrue($confirmed);
        $this->assertTrue($user->fresh()->hasTwoFactorEnabled());

        // Confirming code cannot replay at login; confirm cannot
        // run twice; setup cannot downgrade an enabled factor.
        $this->assertFalse($user->fresh()->verifyTwoFactorCode(Totp::code($secret)));
        $this->assertFalse($user->fresh()->confirmTwoFactorSetup(Totp::code($secret, time() + 30), $recovery));
        $this->assertFalse($user->fresh()->beginTwoFactorSetup(Totp::generateSecret()));
        $this->assertTrue($user->fresh()->hasTwoFactorEnabled());

        // Next TOTP step verifies exactly once.
        $next = Totp::code($secret, time() + 30);
        $verified = $this->assertAutocommitShape(
            fn () => $user->fresh()->verifyTwoFactorCode($next)
        );
        $this->assertTrue($verified);
        $this->assertFalse($user->fresh()->verifyTwoFactorCode($next), 'same step replayed');

        // Recovery code is single-use.
        $this->assertTrue($user->fresh()->verifyTwoFactorCode('AAAAA-BBBBB'));
        $this->assertFalse($user->fresh()->verifyTwoFactorCode('AAAAA-BBBBB'), 'recovery reused');
        $this->assertSame(1, count($user->fresh()->getTwoFactorRecoveryCodes()));
    }

    public function test_email_verify_claim_is_single_use_and_kills_reset_links(): void
    {
        $user = $this->makeUser(['email' => 'old@example.com']);
        $plain = Str::random(64);
        $user->forceFill([
            'pending_email' => 'new@example.com',
            'pending_email_token_hash' => hash('sha256', $plain),
            'pending_email_expires_at' => now()->addHour(),
        ])->save();
        $reset = PasswordResetToken::create([
            'userId' => $user->id,
            'token' => Hash::make('plain-reset-token'),
            'token_hash' => hash('sha256', 'plain-reset-token'),
            'expiresAt' => now()->addHour(),
        ]);

        $response = $this->assertAutocommitShape(
            fn () => $this->actingAs($user, 'sanctum')
                ->postJson('/api/users/me/email/verify', ['token' => $plain])
        );
        $response->assertOk()->assertJsonPath('data.email', 'new@example.com');
        $this->assertNull($user->fresh()->pending_email);
        $this->assertNotNull($reset->fresh()->usedAt, 'reset link to old address must die');

        // Single-use: the same token cannot verify again.
        $this->actingAs($user->fresh(), 'sanctum')
            ->postJson('/api/users/me/email/verify', ['token' => $plain])
            ->assertUnprocessable();
    }

    public function test_password_reset_claim_is_single_use_and_revokes_sessions(): void
    {
        $user = $this->makeUser();
        [$session] = $this->makeSession($user);
        $plain = Str::random(64);
        $token = PasswordResetToken::create([
            'userId' => $user->id,
            'token' => Hash::make($plain),
            'token_hash' => hash('sha256', $plain),
            'expiresAt' => now()->addHour(),
        ]);
        $sibling = PasswordResetToken::create([
            'userId' => $user->id,
            'token' => Hash::make('sibling-token'),
            'token_hash' => hash('sha256', 'sibling-token'),
            'expiresAt' => now()->addHour(),
        ]);

        $response = $this->assertAutocommitShape(
            fn () => $this->postJson('/api/auth/reset-password', [
                'token' => $plain, 'newPassword' => 'brand-new-password-1',
            ])
        );
        $response->assertOk();
        $this->assertTrue(Hash::check('brand-new-password-1', $user->fresh()->passwordHash));
        $this->assertNotNull($token->fresh()->usedAt);
        $this->assertNotNull($sibling->fresh()->usedAt);
        $this->assertNotNull($session->fresh()->revokedAt, 'sessions must be revoked');

        // Single-use.
        $this->postJson('/api/auth/reset-password', [
            'token' => $plain, 'newPassword' => 'another-password-2',
        ])->assertStatus(400);
        $this->assertTrue(Hash::check('brand-new-password-1', $user->fresh()->passwordHash));
    }

    public function test_forgot_password_supersedes_earlier_links(): void
    {
        Notification::fake();
        $user = $this->makeUser(['email' => 'forgot@example.com']);
        $old = PasswordResetToken::create([
            'userId' => $user->id,
            'token' => Hash::make('old-token'),
            'token_hash' => hash('sha256', 'old-token'),
            'expiresAt' => now()->addHour(),
        ]);

        $response = $this->assertAutocommitShape(
            fn () => $this->postJson('/api/auth/forgot-password', ['email' => 'forgot@example.com'])
        );
        $response->assertOk();
        $this->assertNotNull($old->fresh()->usedAt);
        $this->assertSame(1, PasswordResetToken::where('userId', $user->id)
            ->whereNull('usedAt')->count());
    }

    public function test_change_password_revokes_other_sessions_only(): void
    {
        $user = $this->makeUser();
        [$current, $currentPlain] = $this->makeSession($user);
        [$other] = $this->makeSession($user);

        $response = $this->assertAutocommitShape(
            fn () => $this->withToken($currentPlain)->postJson('/api/users/me/password', [
                'current_password' => self::PASSWORD,
                'password' => 'new-password-456',
                'password_confirmation' => 'new-password-456',
            ])
        );
        $response->assertOk();
        $this->assertNotNull($other->fresh()->revokedAt);
        $this->assertNull($current->fresh()->revokedAt);
        $this->assertFalse((bool) $user->fresh()->must_change_password);
    }

    public function test_account_deletion_blocked_then_autocommit_anonymize(): void
    {
        $user = $this->makeUser(['email' => 'delete-me@example.com']);
        [$session] = $this->makeSession($user);
        $organizer = Organizer::factory()->create(['user_id' => $user->id, 'userId' => $user->id]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(2),
        ]);

        // Blocker checked before any write.
        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/users/me', ['password' => self::PASSWORD])
            ->assertStatus(422);
        $this->assertSame('delete-me@example.com', $user->fresh()->email);
        $this->assertNull($session->fresh()->revokedAt);

        $event->delete();
        $response = $this->assertAutocommitShape(
            fn () => $this->actingAs($user, 'sanctum')
                ->deleteJson('/api/users/me', ['password' => self::PASSWORD])
        );
        $response->assertOk();
        $fresh = $user->fresh();
        $this->assertSame('deleted', $fresh->status);
        $this->assertStringEndsWith('@deleted.invalid', $fresh->email);
        $this->assertNotNull($session->fresh()->revokedAt);
    }

    public function test_notification_preferences_update_without_schema_probes(): void
    {
        $user = $this->makeUser();

        $response = $this->assertAutocommitShape(
            fn () => $this->actingAs($user, 'sanctum')
                ->patchJson('/api/users/me/notification-preferences', [
                    'email_marketing' => true,
                    'push_ticket_updates' => true,
                ])
        );
        $response->assertOk()
            ->assertJsonPath('data.email_marketing', true)
            ->assertJsonPath('data.push_ticket_updates', true);
    }
}

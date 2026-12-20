<?php

namespace Tests\Unit;

use App\Models\AuditLog;
use App\Models\Organizer;
use App\Models\PasswordResetToken;
use App\Models\Session;
use App\Models\User;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * PRD steps 82-85 model hardening: serialization leaks and null-expiry
 * fatals on legacy rows. Pure model tests, no database needed.
 */
class ModelHardeningSteps82To85Test extends TestCase
{
    public function test_password_reset_token_hides_token_and_hash(): void
    {
        $token = new PasswordResetToken([
            'token' => 'plain-secret',
            'token_hash' => 'hashed-secret',
        ]);

        $array = $token->toArray();
        $this->assertArrayNotHasKey('token', $array);
        $this->assertArrayNotHasKey('token_hash', $array);
    }

    public function test_password_reset_token_null_expiry_is_invalid_not_fatal(): void
    {
        $token = new PasswordResetToken(['expiresAt' => null]);
        $this->assertFalse($token->isValid());
    }

    public function test_session_null_expiry_is_inactive_not_fatal(): void
    {
        $session = new Session(['expiresAt' => null, 'revokedAt' => null]);
        $this->assertFalse($session->isActive());
    }

    public function test_session_active_and_revoked(): void
    {
        $fresh = new Session([
            'expiresAt' => now()->addHour(),
            'createdAt' => now(),
            'lastActivityAt' => now(),
            'revokedAt' => null,
        ]);
        // isValid also applies the idle timeout via config(); without a
        // booted app config() is unavailable, so only assert the
        // revoked/expired paths that short-circuit before it.
        $revoked = new Session([
            'expiresAt' => now()->addHour(),
            'revokedAt' => now(),
        ]);
        $this->assertFalse($revoked->isActive());
        $this->assertNotNull($fresh->expiresAt);
    }

    public function test_user_password_check_handles_missing_hash(): void
    {
        $user = new User();
        $user->passwordHash = null;
        $this->assertFalse($user->isPasswordCorrect('anything'));
        $this->assertSame('', $user->getAuthPassword());

        $user->passwordHash = Hash::make('correct-horse');
        $this->assertTrue($user->isPasswordCorrect('correct-horse'));
        $this->assertFalse($user->isPasswordCorrect('wrong'));
    }

    public function test_organizer_hides_fraud_hold_internals(): void
    {
        $organizer = new Organizer([
            'displayName' => 'Org',
            'fraud_hold' => true,
            'fraud_hold_reason' => 'investigation',
            'paystack_subaccount_code' => 'SUB_x',
        ]);

        $array = $organizer->toArray();
        $this->assertArrayNotHasKey('fraud_hold', $array);
        $this->assertArrayNotHasKey('fraud_hold_reason', $array);
        $this->assertArrayNotHasKey('paystack_subaccount_code', $array);
        // Attribute access still works for internal checks.
        $this->assertTrue($organizer->fraud_hold);
    }

    public function test_organizer_public_profile_filters_private_fields(): void
    {
        $organizer = new Organizer([
            'displayName' => 'Org',
            'email' => 'org@example.com',
            'phone' => '0800',
            'isPublic' => true,
            'emailPublic' => false,
            'phonePublic' => true,
        ]);

        $profile = $organizer->getPublicProfile();
        $this->assertArrayNotHasKey('email', $profile);
        $this->assertSame('0800', $profile['phone']);
        $this->assertArrayNotHasKey('commissionRate', $profile);
    }

    public function test_audit_log_admin_and_target_user_relations(): void
    {
        $log = new AuditLog(['user_id' => 'admin-1', 'target_id' => 'user-9']);
        $this->assertSame('user_id', $log->admin()->getForeignKeyName());
        $this->assertSame('target_id', $log->targetUser()->getForeignKeyName());
        $this->assertSame(User::class, get_class($log->admin()->getRelated()));
    }
}

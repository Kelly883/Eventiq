<?php

namespace Tests\Feature;

use App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck;
use App\Features\OrganizerOnboarding\Services\OrganizerKycService;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Slice A residuals (2026-12-30): KYC identity/business + phone/bank
 * multi-write partial completion, and venue-staff Schema probes.
 *
 * Failures are injected with one-shot model-event exceptions at the
 * exact mid-sequence write, then the SAME submission is retried:
 * compensation must leave no half-applied state and the retry must
 * succeed without duplicate rows. Sandbox KYC only; gateway mocked.
 */
class RemainingResiduals20261230ATest extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        config(['organizer.kyc.provider' => 'sandbox']);
    }

    /** @return array{0: User, 1: Organizer} */
    private function makeOrganizer(array $attrs = [], string $role = 'organizer', array $userAttrs = []): array
    {
        $user = User::factory()->create(array_merge([
            'name' => 'Adewale Bello',
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
        ], $userAttrs));
        $user->roles()->syncWithoutDetaching([Role::where('name', $role)->value('id')]);
        $organizer = Organizer::create(array_merge([
            'user_id' => $user->id, 'userId' => $user->id,
            'displayName' => 'Adewale Bello', 'email' => $user->email,
            'verificationStatus' => 'unverified', 'currency' => 'NGN', 'isPublic' => true,
        ], $attrs));

        return [$user, $organizer];
    }

    private function tier1(array $attrs = []): array
    {
        return $this->makeOrganizer(array_merge([
            'verificationStatus' => 'verified',
            'phone' => '+2348031234567', 'phone_verified_at' => now(),
            'bank_verified_at' => now(), 'bank_code' => '058',
            'bank_account_name' => 'Adewale Bello', 'bank_account_last4' => '6789',
            'verified_at' => now(), 'verification_tier' => 1,
        ], $attrs));
    }

    private function identityPayload(array $over = []): array
    {
        return array_merge([
            'type' => 'bvn', 'number' => '12345678901',
            'legalName' => 'Adewale Bello', 'dateOfBirth' => '1990-05-01',
            'consent' => true,
        ], $over);
    }

    // ------------------------------------------------------------- KYC

    public function test_identity_apply_failure_compensates_check_and_retry_is_clean(): void
    {
        [$user, $organizer] = $this->tier1();

        // Die exactly on the organizer identity save, after the
        // passed check row has been recorded.
        $armed = true;
        Organizer::updating(function (Organizer $o) use (&$armed) {
            if ($armed && $o->isDirty('kyc_status') && $o->kyc_status === 'verified') {
                $armed = false;
                throw new \RuntimeException('injected identity apply failure');
            }
        });

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertStatus(500);

        // No half-applied state: no stranded passed check, organizer
        // identity fields and tier untouched.
        $this->assertSame(0, OrganizerVerificationCheck::where('organizer_id', $organizer->id)->count());
        $fresh = $organizer->fresh();
        $this->assertNotSame('verified', $fresh->kyc_status);
        $this->assertNull($fresh->identity_hash);
        $this->assertSame(1, (int) $fresh->verification_tier);

        // Same submission retries cleanly, exactly one check row.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk()->assertJsonPath('tier', 2)->assertJsonPath('amlStatus', 'clear');
        $this->assertSame(1, OrganizerVerificationCheck::where('organizer_id', $organizer->id)
            ->where('type', 'identity_bvn')->where('status', 'passed')->count());
        $this->assertSame(2, (int) $organizer->fresh()->verification_tier);
    }

    public function test_identity_replay_heals_stale_aml_and_tier_without_duplicate_check(): void
    {
        [$user, $organizer] = $this->tier1();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk();

        // Simulate an attempt that died after the identity save:
        // AML never screened, tier cache stale.
        $organizer->forceFill([
            'aml_status' => 'not_screened', 'aml_screened_at' => null,
            'aml_expires_at' => null, 'verification_tier' => 1,
        ])->save();
        $identityChecks = OrganizerVerificationCheck::where('type', 'identity_bvn')->count();

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk()->assertJsonPath('tier', 2)->assertJsonPath('amlStatus', 'clear');

        $fresh = $organizer->fresh();
        $this->assertSame('clear', $fresh->aml_status);
        $this->assertSame(2, (int) $fresh->verification_tier);
        $this->assertSame($identityChecks,
            OrganizerVerificationCheck::where('type', 'identity_bvn')->count());

        // A further replay is a pure no-op (no new check rows at all).
        $total = OrganizerVerificationCheck::count();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk();
        $this->assertSame($total, OrganizerVerificationCheck::count());
    }

    public function test_business_replay_heals_without_duplicate_check(): void
    {
        [$user, $organizer] = $this->tier1();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk();
        $payload = [
            'businessName' => 'Bello Events Limited', 'businessType' => 'limited company',
            'cacNumber' => 'RC1234567', 'tin' => '12345678',
            'registeredAddress' => '1 Allen Avenue, Lagos',
            'directors' => ['Adewale Bello'], 'consent' => true,
        ];
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/business', $payload)
            ->assertOk()->assertJsonPath('tier', 3);

        $organizer->forceFill([
            'aml_status' => 'not_screened', 'aml_screened_at' => null,
            'aml_expires_at' => null, 'verification_tier' => 2,
        ])->save();
        $kybChecks = OrganizerVerificationCheck::where('type', 'business_kyb')->count();

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/business', $payload)
            ->assertOk()->assertJsonPath('tier', 3)->assertJsonPath('amlStatus', 'clear');
        $this->assertSame($kybChecks,
            OrganizerVerificationCheck::where('type', 'business_kyb')->count());
        $this->assertSame(3, (int) $organizer->fresh()->verification_tier);
    }

    public function test_review_retry_heals_claimed_but_unapplied_decision(): void
    {
        [, $organizer] = $this->tier1();
        [$admin] = $this->makeOrganizer([], 'admin');

        // A decision was claimed (status flipped) but the process
        // died before the organizer effects landed.
        $check = OrganizerVerificationCheck::create([
            'organizer_id' => $organizer->id, 'type' => 'identity_bvn',
            'provider' => 'sandbox', 'status' => 'passed',
            'reference' => 'sandbox-ref', 'subject_last4' => '9999',
            'subject_hash' => OrganizerKycService::subjectHash('bvn', '12345679999'),
            'name_match' => true, 'dob_match' => true,
            'reviewed_by' => $admin->id, 'reviewed_at' => now(),
            'metadata' => ['legal_name_supplied' => true],
        ]);
        $this->assertNotSame('verified', $organizer->fresh()->kyc_status);

        // Repeating the same decision heals instead of 422ing.
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification-checks/{$check->id}/review",
                ['decision' => 'approve', 'reason' => 'Documents checked.'])
            ->assertOk()->assertJsonPath('organizer.tier', 2);
        $this->assertSame('verified', $organizer->fresh()->kyc_status);

        // Idempotent replay, and a conflicting decision still 422s.
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification-checks/{$check->id}/review",
                ['decision' => 'approve', 'reason' => 'Documents checked.'])
            ->assertOk();
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification-checks/{$check->id}/review",
                ['decision' => 'reject', 'reason' => 'changed my mind'])
            ->assertStatus(422);
        $this->assertSame('verified', $organizer->fresh()->kyc_status);
    }

    // ----------------------------------------------------- phone / bank

    public function test_phone_confirm_failure_does_not_burn_code_and_retry_completes(): void
    {
        [$user, $organizer] = $this->makeOrganizer([
            'bank_verified_at' => now(), 'bank_code' => '058',
            'bank_account_name' => 'Adewale Bello', 'bank_account_last4' => '6789',
        ]);
        $phone = '+2348031234567';
        $code = '123456';
        DB::table('delivery_contact_verifications')->insert([
            'user_id' => $user->id, 'channel' => 'organizer_phone',
            'target_hash' => hash('sha256', $phone),
            'code_hash' => hash_hmac('sha256', "organizer_phone|{$phone}|{$code}", (string) config('app.key')),
            'attempts' => 0, 'expires_at' => now()->addMinutes(15),
            'created_at' => now(), 'updated_at' => now(),
        ]);

        $armed = true;
        Organizer::updating(function (Organizer $o) use (&$armed) {
            if ($armed && $o->isDirty('phone_verified_at') && $o->phone_verified_at !== null) {
                $armed = false;
                throw new \RuntimeException('injected phone save failure');
            }
        });

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/phone/confirm',
                ['phone' => '0803 123 4567', 'code' => $code])
            ->assertStatus(500);

        // Code not burned, factor not half-set.
        $this->assertNull(DB::table('delivery_contact_verifications')->value('consumed_at'));
        $this->assertNull($organizer->fresh()->phone_verified_at);

        // Same code retries and completes Tier 1.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/phone/confirm',
                ['phone' => '0803 123 4567', 'code' => $code])
            ->assertOk()->assertJsonPath('phoneVerified', true)
            ->assertJsonPath('verificationStatus', 'verified')
            ->assertJsonPath('tier', 1);
        $this->assertNotNull(DB::table('delivery_contact_verifications')->value('consumed_at'));
        $this->assertSame(1, (int) $organizer->fresh()->verification_tier);
    }

    public function test_bank_change_failure_restores_previous_default_and_factor(): void
    {
        [$user, $organizer] = $this->makeOrganizer([
            'bank_verified_at' => now(), 'bank_code' => '058',
            'bank_account_name' => 'Adewale Bello', 'bank_account_last4' => '6789',
            'payout_method_ever_added_at' => now(),
        ], 'organizer', ['passwordHash' => Hash::make('secret-password')]);
        $previous = OrganizerPayoutMethod::create([
            'organizer_id' => $organizer->id, 'bank_code' => '058',
            'account_number' => '0123456789', 'account_name' => 'Adewale Bello',
            'gateway' => 'paystack', 'is_default' => true,
            'verification_status' => 'verified', 'verified_at' => now(),
        ]);

        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->andReturn(['account_name' => 'Adewale Bello']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        // Die after the new method row is created (before the
        // sequence completes).
        $armed = true;
        OrganizerPayoutMethod::created(function () use (&$armed) {
            if ($armed) {
                $armed = false;
                throw new \RuntimeException('injected payout method failure');
            }
        });

        $payload = [
            'gateway' => 'paystack', 'bankCode' => '058',
            'accountNumber' => '9876543210', 'accountName' => 'Adewale Bello',
            'currentPassword' => 'secret-password',
        ];
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', $payload)
            ->assertStatus(500);

        // Previous destination fully intact: default, factor, no
        // orphan new method.
        $this->assertTrue((bool) $previous->fresh()->is_default);
        $this->assertSame(1, OrganizerPayoutMethod::where('organizer_id', $organizer->id)->count());
        $this->assertSame('6789', $organizer->fresh()->bank_account_last4);

        // Retry lands the change.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', $payload)
            ->assertOk()->assertJsonPath('bankVerified', true);
        $this->assertFalse((bool) $previous->fresh()->is_default);
        $this->assertSame('3210', $organizer->fresh()->bank_account_last4);
        $this->assertSame(1, OrganizerPayoutMethod::where('organizer_id', $organizer->id)
            ->where('is_default', true)->count());
    }

    // ------------------------------------------------------ venue staff

    /** @return array{0: User, 1: Event, 2: User} organizer, event, staff */
    private function venueFixture(array $staffAttrs = []): array
    {
        $organizer = User::factory()->create([
            'role' => 'organizer',
            'role_id' => Role::where('name', 'organizer')->value('id'),
        ]);
        $organizer->roles()->syncWithoutDetaching([Role::where('name', 'organizer')->value('id')]);
        $profile = $organizer->organizer()->firstOrCreate([], ['displayName' => $organizer->name]);
        $event = Event::factory()->create([
            'organizer_id' => $profile->id, 'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(2), 'end_datetime' => now()->addDays(2)->addHours(3),
        ]);
        $staff = User::factory()->create(array_merge([
            'role' => 'attendee',
            'role_id' => Role::where('name', 'attendee')->value('id'),
        ], $staffAttrs));
        $staff->roles()->syncWithoutDetaching([Role::where('name', 'attendee')->value('id')]);
        if (array_key_exists('role_id', $staffAttrs)) {
            // User creation backfills role_id from the legacy role
            // string; force the requested value at the DB level.
            DB::table('users')->where('id', $staff->id)
                ->update(['role_id' => $staffAttrs['role_id']]);
        }

        return [$organizer, $event, $staff->fresh()];
    }

    public function test_venue_staff_assign_runs_no_schema_introspection(): void
    {
        [$organizer, $event, $staff] = $this->venueFixture();
        // venue_staff role deliberately absent (migration seeds
        // it): ensureByName's insert path is part of the assign
        // submit path and must not probe the roles schema.
        DB::table('roles')->where('name', 'venue_staff')->delete();
        $this->assertDatabaseMissing('roles', ['name' => 'venue_staff']);

        $queries = [];
        DB::listen(function ($query) use (&$queries) {
            $queries[] = strtolower($query->sql);
        });

        $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email])
            ->assertStatus(202);

        $this->assertTrue($staff->fresh()->hasRole('venue_staff'));
        $this->assertDatabaseCount('event_venue_staff', 1);
        foreach ($queries as $sql) {
            $isIntrospection = str_contains($sql, 'pg_attribute')
                || str_contains($sql, 'information_schema')
                || str_contains($sql, 'sqlite_master')
                || str_starts_with($sql, 'pragma');
            if ($isIntrospection) {
                // The audit logger's deliberate audit_logs probe is
                // the one tolerated introspection (see forms audit
                // test); venue-staff tables must never be probed.
                $this->assertStringContainsString('audit_logs', $sql,
                    "schema introspection in venue-staff assign: {$sql}");
            }
        }
    }

    public function test_venue_staff_assign_failure_compensates_and_retry_heals(): void
    {
        // role_id empty so the grant promotes the primary role —
        // that save is the injected failure point.
        [$organizer, $event, $staff] = $this->venueFixture(['role_id' => null]);

        $armed = true;
        User::updating(function (User $u) use (&$armed, $staff) {
            if ($armed && (string) $u->id === (string) $staff->id
                && $u->isDirty('role') && $u->role === 'venue_staff') {
                $armed = false;
                throw new \RuntimeException('injected role grant failure');
            }
        });

        $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email])
            ->assertStatus(500);

        // No assignment, no role pivot, primary role untouched.
        $this->assertDatabaseCount('event_venue_staff', 0);
        $this->assertFalse($staff->fresh()->hasRole('venue_staff'));
        $this->assertSame('attendee', $staff->fresh()->role);

        $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email])
            ->assertStatus(202);
        $this->assertDatabaseCount('event_venue_staff', 1);
        $this->assertTrue($staff->fresh()->hasRole('venue_staff'));
    }

    public function test_venue_staff_unassign_failure_restores_assignment(): void
    {
        [$organizer, $event, $staff] = $this->venueFixture(['role_id' => null]);
        $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/venue/events/{$event->id}/staff", ['email' => $staff->email])
            ->assertStatus(202);
        $this->assertSame('venue_staff', $staff->fresh()->role);

        // Die on the primary-role demotion, after the assignment
        // delete and pivot detach.
        $armed = true;
        User::updating(function (User $u) use (&$armed, $staff) {
            if ($armed && (string) $u->id === (string) $staff->id
                && $u->isDirty('role') && $u->role === 'attendee') {
                $armed = false;
                throw new \RuntimeException('injected role drop failure');
            }
        });

        $this->actingAs($organizer, 'sanctum')
            ->deleteJson("/api/venue/events/{$event->id}/staff/{$staff->id}")
            ->assertStatus(500);

        // Assignment restored, so the retry is not a 404 and the
        // role state is still coherent.
        $this->assertDatabaseCount('event_venue_staff', 1);
        $this->assertTrue($staff->fresh()->hasRole('venue_staff'));

        $this->actingAs($organizer, 'sanctum')
            ->deleteJson("/api/venue/events/{$event->id}/staff/{$staff->id}")
            ->assertOk();
        $this->assertDatabaseCount('event_venue_staff', 0);
        $this->assertFalse($staff->fresh()->hasRole('venue_staff'));
    }
}

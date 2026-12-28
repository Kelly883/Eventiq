<?php

namespace Tests\Feature;

use App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck;
use App\Features\OrganizerOnboarding\Services\OrganizerKycService;
use App\Features\OrganizerOnboarding\Services\OrganizerVerificationService;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** KYC/KYB tiers 2-3 + AML + central payout eligibility (sandbox). */
class OrganizerKycKybTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        config(['organizer.kyc.provider' => 'sandbox']);
    }

    private function makeOrganizer(array $attrs = [], string $role = 'organizer'): array
    {
        $user = User::factory()->create([
            'name' => 'Adewale Bello',
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
        ]);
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
            'phone_verified_at' => now(), 'bank_verified_at' => now(),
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

    public function test_tier0_cannot_start_identity_and_consent_required(): void
    {
        [$user] = $this->makeOrganizer();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertStatus(422);
        [$user1] = $this->tier1();
        $this->actingAs($user1, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity',
                $this->identityPayload(['consent' => false]))
            ->assertStatus(422);
        $this->actingAs($user1, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity',
                $this->identityPayload(['dateOfBirth' => now()->subYears(17)->toDateString()]))
            ->assertStatus(422);
    }

    public function test_bvn_pass_reaches_tier2_aml_clear_and_stores_no_raw_number(): void
    {
        [$user, $organizer] = $this->tier1();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk()
            ->assertJsonPath('tier', 2)
            ->assertJsonPath('identityVerified', true)
            ->assertJsonPath('identityLast4', '8901')
            ->assertJsonPath('amlStatus', 'clear')
            ->assertJsonPath('payoutLimitMinor', 1000000000);

        $fresh = $organizer->fresh();
        $this->assertSame(2, (int) $fresh->verification_tier);
        $this->assertNotNull($fresh->identity_hash);
        $this->assertStringNotContainsString('12345678901', json_encode($fresh->getAttributes()));
        $this->assertStringNotContainsString('12345678901',
            json_encode(OrganizerVerificationCheck::all()->toArray()));
        $this->assertDatabaseHas('organizer_verification_checks', [
            'organizer_id' => $organizer->id, 'type' => 'identity_bvn', 'status' => 'passed',
        ]);
        $this->assertDatabaseHas('organizer_verification_checks', [
            'organizer_id' => $organizer->id, 'type' => 'aml_screening', 'status' => 'passed',
        ]);
    }

    public function test_failed_and_manual_identity_and_admin_approve(): void
    {
        [$user, $organizer] = $this->tier1();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity',
                $this->identityPayload(['number' => '11111111111']))
            ->assertStatus(422);
        $this->assertSame('failed', $organizer->fresh()->kyc_status);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity',
                $this->identityPayload(['number' => '12345679999']))
            ->assertStatus(202)->assertJsonPath('reviewStatus', 'manual_review');
        $check = OrganizerVerificationCheck::where('status', 'manual_review')->firstOrFail();

        [$admin] = $this->makeOrganizer([], 'admin');
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/organizers/verification-checks?status=manual_review')
            ->assertOk()->assertJsonPath('meta.total', 1);
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification-checks/{$check->id}/review",
                ['decision' => 'approve', 'reason' => 'Documents checked against bank record.'])
            ->assertOk()->assertJsonPath('organizer.tier', 2);
        $this->assertSame('verified', $organizer->fresh()->kyc_status);
        // Second decision is refused.
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification-checks/{$check->id}/review",
                ['decision' => 'reject', 'reason' => 'again'])
            ->assertStatus(422);
    }

    public function test_duplicate_identity_goes_to_manual_review(): void
    {
        [$userA] = $this->tier1();
        $this->actingAs($userA, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk();
        [$userB] = $this->tier1();
        $this->actingAs($userB, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertStatus(202);
        $this->assertDatabaseHas('organizer_verification_checks', [
            'status' => 'manual_review', 'result_code' => 'duplicate_identity',
        ]);
    }

    public function test_kyb_requires_tier2_then_reaches_tier3_unlimited(): void
    {
        [$user, $organizer] = $this->tier1();
        $payload = [
            'businessName' => 'Bello Events Limited', 'businessType' => 'limited company',
            'cacNumber' => 'RC1234567', 'tin' => '12345678',
            'registeredAddress' => '1 Allen Avenue, Lagos',
            'directors' => ['Adewale Bello'], 'consent' => true,
        ];
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/business', $payload)
            ->assertStatus(422);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/business', $payload)
            ->assertOk()
            ->assertJsonPath('tier', 3)
            ->assertJsonPath('kybVerified', true)
            ->assertJsonPath('payoutLimitMinor', null);
        $fresh = $organizer->fresh();
        $this->assertSame('4567', $fresh->cac_last4);
        $this->assertStringNotContainsString('12345678', json_encode($fresh->getAttributes()));
    }

    public function test_central_eligibility_limits_aml_and_expiry(): void
    {
        $svc = app(OrganizerVerificationService::class);
        [, $t1] = $this->tier1();
        $this->assertTrue($svc->payoutEligibility($t1, 100000000)['eligible']); // ₦1m
        $over = $svc->payoutEligibility($t1, 100000001);
        $this->assertFalse($over['eligible']);
        $this->assertSame(2, $over['requiredTier']);
        $this->assertContains('payout_limit_exceeded_for_tier', $over['reasons']);

        [, $t0] = $this->makeOrganizer();
        $this->assertSame('organizer_unverified', $svc->payoutBlockReason($t0, 100));

        $t1->forceFill(['aml_status' => 'hit'])->save();
        $this->assertSame('aml_hit', $svc->payoutBlockReason($t1->fresh(), 100));
        $t1->forceFill(['aml_status' => 'review'])->save();
        $this->assertSame('aml_review_pending', $svc->payoutBlockReason($t1->fresh(), 100));

        // Expired identity drops Tier 2 back to Tier 1.
        [, $t2] = $this->tier1([
            'kyc_status' => 'verified', 'identity_verified_at' => now()->subYear(),
            'identity_expires_at' => now()->subDay(), 'aml_status' => 'clear',
            'aml_expires_at' => now()->addMonth(),
        ]);
        $this->assertSame(1, $svc->tier($t2));
    }

    public function test_aml_screening_hit_and_pep_review_block_payouts(): void
    {
        [, $organizer] = $this->tier1();
        $kyc = app(OrganizerKycService::class);
        $out = $kyc->screenAml($organizer, ['Sanctioned Person']);
        $this->assertSame('hit', $out['status']);
        $this->assertSame('aml_hit',
            app(OrganizerVerificationService::class)->payoutBlockReason($organizer->fresh(), 100));

        $out = $kyc->screenAml($organizer->fresh(), ['Pep Politically Exposed']);
        $this->assertSame('review', $out['status']);

        // Admin approves the AML review check -> clear.
        $check = OrganizerVerificationCheck::where('type', 'aml_screening')
            ->where('status', 'manual_review')->firstOrFail();
        [$admin] = $this->makeOrganizer([], 'admin');
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification-checks/{$check->id}/review",
                ['decision' => 'approve', 'reason' => 'PEP is organizer, source of funds documented.'])
            ->assertOk();
        $this->assertSame('clear', $organizer->fresh()->aml_status);
    }

    public function test_admin_revoke_identity_and_rescreen_and_non_admin_blocked(): void
    {
        [$user, $organizer] = $this->tier1();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $this->identityPayload())
            ->assertOk();
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification",
                ['action' => 'revoke_identity', 'reason' => 'x'])
            ->assertStatus(403);

        [$admin] = $this->makeOrganizer([], 'admin');
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification",
                ['action' => 'rescreen_aml', 'reason' => 'Periodic rescreen'])
            ->assertOk()->assertJsonPath('organizer.amlStatus', 'clear');
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification",
                ['action' => 'revoke_identity', 'reason' => 'Provider reported mismatch'])
            ->assertOk()->assertJsonPath('organizer.tier', 1);
        $this->assertNull($organizer->fresh()->identity_hash);
    }

    public function test_status_payload_tier0_and_tier1_next_steps(): void
    {
        [$user] = $this->makeOrganizer();
        $this->actingAs($user, 'sanctum')->getJson('/api/organizers/me/verification')
            ->assertOk()->assertJsonPath('tier', 0)
            ->assertJsonPath('salesCapMinor', 50000000)
            ->assertJsonPath('payoutLimitMinor', 0);
        [$user1] = $this->tier1();
        $this->actingAs($user1, 'sanctum')->getJson('/api/organizers/me/verification')
            ->assertOk()->assertJsonPath('tier', 1)
            ->assertJsonPath('salesCapMinor', null)
            ->assertJsonPath('payoutEligible', true);
    }
}

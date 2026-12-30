<?php

namespace Tests\Feature;

use App\Features\OrganizerOnboarding\Services\OrganizerVerificationService;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payouts\Models\Payout;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Queue;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Organizer payout destination security: delete-then-add bypass,
 * bank-factor revocation, name-match initials, per-currency
 * summaries, verified-tier fail-closed adds, retry pre-checks.
 * Gateway resolution is mocked; no live calls.
 */
class OrganizerPayoutSecurityTest extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

    private const PASSWORD = 'secret-password';

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
    }

    /** @return array{0: User, 1: Organizer} */
    private function makeOrganizer(array $attrs = []): array
    {
        $user = User::factory()->create([
            'role' => 'organizer',
            'role_id' => Role::where('name', 'organizer')->value('id'),
        ]);
        $user->roles()->syncWithoutDetaching([Role::where('name', 'organizer')->value('id')]);
        $user->forceFill(['passwordHash' => Hash::make(self::PASSWORD)])->save();
        $organizer = Organizer::create(array_merge([
            'user_id' => $user->id,
            'userId' => $user->id,
            'displayName' => $user->name,
            'email' => $user->email,
            'verificationStatus' => 'unverified',
            'currency' => 'NGN',
            'isPublic' => true,
        ], $attrs));

        return [$user, $organizer];
    }

    private function makeVerifiedOrganizer(array $attrs = []): array
    {
        return $this->makeOrganizer(array_merge([
            'verificationStatus' => 'verified',
            'phone_verified_at' => now(),
            'bank_verified_at' => now(),
            'bank_code' => '058',
            'bank_account_last4' => '6789',
            'bank_account_name' => 'Adewale Bello',
            'verified_at' => now(),
            'verification_method' => 'phone_otp+bank_name_match',
        ], $attrs));
    }

    private function addMethod(Organizer $organizer, array $attrs = []): OrganizerPayoutMethod
    {
        return OrganizerPayoutMethod::create(array_merge([
            'organizer_id' => $organizer->id,
            'bank_code' => '058',
            'bank_name' => 'GTBank',
            'account_number' => '0123456789',
            'account_name' => 'Adewale Bello',
            'is_default' => true,
            'verification_status' => 'verified',
            'verified_at' => now(),
        ], $attrs));
    }

    private function mockResolve(?string $resolvedName, bool $throws = false): void
    {
        $mock = Mockery::mock(PaymentGatewayService::class);
        if ($throws) {
            $mock->shouldReceive('resolveBankAccount')->andThrow(new \RuntimeException('gateway down'));
        } else {
            $mock->shouldReceive('resolveBankAccount')
                ->andReturn(['account_name' => $resolvedName]);
        }
        $this->app->instance(PaymentGatewayService::class, $mock);
    }

    // ---- HIGH: delete-then-add bypass (stolen session) -------------

    public function test_stolen_session_cannot_delete_then_add_attacker_account(): void
    {
        [$user, $organizer] = $this->makeVerifiedOrganizer();
        $method = $this->addMethod($organizer);
        $this->mockResolve('Attacker Account');

        // No password: delete is refused, destination intact.
        $this->actingAs($user, 'sanctum')
            ->deleteJson("/api/organizer/payout-methods/{$method->id}")
            ->assertUnprocessable()
            ->assertJsonValidationErrors('current_password');
        // Wrong password: same.
        $this->actingAs($user, 'sanctum')
            ->deleteJson("/api/organizer/payout-methods/{$method->id}", [
                'current_password' => 'not-the-password',
            ])->assertUnprocessable();
        $this->assertDatabaseHas('organizer_payout_methods', ['id' => $method->id]);

        // Even after a legitimate password delete, the tombstone
        // keeps the next add a change: no password -> 422, and with
        // the password it still cools off for 48h.
        $this->actingAs($user, 'sanctum')
            ->deleteJson("/api/organizer/payout-methods/{$method->id}", [
                'current_password' => self::PASSWORD,
            ])->assertNoContent();
        $this->assertNotNull($organizer->fresh()->payout_method_ever_added_at);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '044', 'account_number' => '9876543210', 'is_default' => true,
            ])->assertUnprocessable()->assertJsonValidationErrors('current_password');
        $this->assertSame(0, OrganizerPayoutMethod::where('organizer_id', $organizer->id)->count());

        $created = $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '044', 'account_number' => '9876543210', 'is_default' => true,
                'current_password' => self::PASSWORD,
            ])->assertCreated();
        $this->assertNotNull($created->json('cooling_off_until'));
    }

    public function test_first_add_has_no_password_or_cooling_and_sets_tombstone(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $this->mockResolve('Adewale Bello');

        $created = $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '058', 'account_number' => '0123456789',
            ])->assertCreated();
        $this->assertNull($created->json('cooling_off_until'));
        $this->assertNotNull($organizer->fresh()->payout_method_ever_added_at);

        $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizer/payout-methods')
            ->assertOk()
            ->assertJsonPath('has_had_payout_method', true)
            ->assertJsonPath('verification.verificationStatus', 'unverified')
            ->assertJsonPath('verification.payoutEligible', false);
    }

    public function test_bank_endpoint_replacing_default_requires_password(): void
    {
        [$user, $organizer] = $this->makeOrganizer(['phone_verified_at' => now()]);
        $this->addMethod($organizer);
        $this->mockResolve('Adewale Bello');

        // Different account, no password: refused before any change.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', [
                'gateway' => 'paystack', 'bankCode' => '044',
                'accountNumber' => '9876543210', 'accountName' => 'Adewale Bello',
            ])->assertUnprocessable()->assertJsonValidationErrors('currentPassword');
        $this->assertSame(1, OrganizerPayoutMethod::where('organizer_id', $organizer->id)->count());
        $this->assertNull($organizer->fresh()->bank_verified_at);

        // With password: replaces, cools off, bank factor lands.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', [
                'gateway' => 'paystack', 'bankCode' => '044',
                'accountNumber' => '9876543210', 'accountName' => 'Adewale Bello',
                'currentPassword' => self::PASSWORD,
            ])->assertOk()->assertJsonPath('bankVerified', true);
        $newDefault = OrganizerPayoutMethod::where('organizer_id', $organizer->id)
            ->where('is_default', true)->first();
        $this->assertSame('3210', $newDefault->last4());
        $this->assertTrue($newDefault->isCoolingOff());

        // Re-verifying the same default account needs no password.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', [
                'gateway' => 'paystack', 'bankCode' => '044',
                'accountNumber' => '9876543210', 'accountName' => 'Adewale Bello',
            ])->assertOk();
    }

    // ---- HIGH: deleting verified method revokes bank factor --------

    public function test_deleting_last_verified_method_revokes_bank_factor_and_tier(): void
    {
        [$user, $organizer] = $this->makeVerifiedOrganizer();
        $method = $this->addMethod($organizer);

        $this->actingAs($user, 'sanctum')
            ->deleteJson("/api/organizer/payout-methods/{$method->id}", [
                'current_password' => self::PASSWORD,
            ])->assertNoContent();

        $organizer->refresh();
        $this->assertNull($organizer->bank_verified_at);
        $this->assertNull($organizer->bank_account_last4);
        $this->assertSame('unverified', $organizer->verificationStatus);
        $this->assertNull($organizer->verified_at);
        $this->assertNotNull($organizer->phone_verified_at); // phone factor retained
        $this->assertDatabaseHas('audit_logs', ['action' => 'organizer.bank_factor_revoked']);
    }

    public function test_deleting_verified_method_keeps_factor_when_another_verified_remains(): void
    {
        [$user, $organizer] = $this->makeVerifiedOrganizer();
        $default = $this->addMethod($organizer);
        $this->addMethod($organizer, [
            'bank_code' => '044', 'account_number' => '9876543210',
            'account_name' => 'Adewale Bello', 'is_default' => false,
        ]);

        $this->actingAs($user, 'sanctum')
            ->deleteJson("/api/organizer/payout-methods/{$default->id}", [
                'current_password' => self::PASSWORD,
            ])->assertNoContent();

        $organizer->refresh();
        $this->assertNotNull($organizer->bank_verified_at);
        $this->assertSame('verified', $organizer->verificationStatus);
        // Masked details repoint at the remaining verified method.
        $this->assertSame('3210', $organizer->bank_account_last4);
        $this->assertSame('044', $organizer->bank_code);
    }

    // ---- MEDIUM: name-match initials --------------------------------

    public function test_name_match_initials_alone_never_verify(): void
    {
        $svc = app(OrganizerVerificationService::class);
        $this->assertFalse($svc->namesMatch('A B', 'Adewale Bello'));
        $this->assertFalse($svc->namesMatch('A. B.', 'Adewale Bello'));
        $this->assertFalse($svc->namesMatch('Adewale Bello', 'A B'));
        // Initial + full surname still verifies (existing behaviour).
        $this->assertTrue($svc->namesMatch('A. Bello', 'Adewale Bello'));
        $this->assertTrue($svc->namesMatch('Adewale Bello', 'BELLO ADEWALE'));
        // Genuinely short identical names still verify.
        $this->assertTrue($svc->namesMatch('Jo Li', 'Li Jo'));
        $this->assertFalse($svc->namesMatch('Jo Li', 'John Little'));
    }

    // ---- MEDIUM: per-currency summaries -----------------------------

    public function test_organizer_summary_never_sums_across_currencies(): void
    {
        [$user, $organizer] = $this->makeVerifiedOrganizer();
        Payout::factory()->calculated()->create([
            'organizer_id' => $organizer->id, 'payout_amount' => '5000.00', 'currency' => 'NGN']);
        Payout::factory()->completed()->create([
            'organizer_id' => $organizer->id, 'payout_amount' => '2000.00', 'currency' => 'USD']);
        Payout::factory()->approved()->create([
            'organizer_id' => $organizer->id, 'payout_amount' => '300.00', 'currency' => 'USD']);

        $summary = $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizer/payouts/summary')->assertOk();
        // Top level is NGN only (labelled), USD kept separate.
        $summary->assertJsonPath('currency', 'NGN')
            ->assertJsonPath('total_owed', 5000)
            ->assertJsonPath('total_processed', 0)
            ->assertJsonPath('byCurrency.NGN.total_owed', 5000)
            ->assertJsonPath('byCurrency.USD.currency', 'USD')
            ->assertJsonPath('byCurrency.USD.total_owed', 300)
            ->assertJsonPath('byCurrency.USD.total_processed', 2000)
            ->assertJsonPath('verification.payoutEligible', true);
        $this->assertEqualsCanonicalizing(['NGN', 'USD'], $summary->json('currencies'));

        // Explicit currency switches the top level, still unmixed.
        $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizer/payouts/summary?currency=USD')
            ->assertOk()
            ->assertJsonPath('currency', 'USD')
            ->assertJsonPath('total_owed', 300)
            ->assertJsonPath('byCurrency.NGN.total_owed', 5000);
    }

    public function test_admin_summary_by_currency_and_unverified_reason(): void
    {
        [$user, $organizer] = $this->makeOrganizer(); // unverified, no grandfathering
        Payout::factory()->calculated()->create([
            'organizer_id' => $organizer->id, 'payout_amount' => '5000.00', 'currency' => 'NGN']);
        Payout::factory()->calculated()->create([
            'organizer_id' => $organizer->id, 'payout_amount' => '700.00', 'currency' => 'USD']);

        // Organizer sees the clear reason they are payout-blocked.
        $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizer/payouts/summary')
            ->assertOk()
            ->assertJsonPath('verification.payoutEligible', false)
            ->assertJsonPath('verification.reasons', ['phone_not_verified', 'bank_not_verified']);

        $admin = User::factory()->create(['role_id' => Role::where('name', 'admin')->value('id')]);
        $admin->roles()->syncWithoutDetaching([Role::where('name', 'admin')->value('id')]);
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/settlements/summary')
            ->assertOk()
            ->assertJsonPath('currency', 'NGN')
            ->assertJsonPath('total_owed', 5000)
            ->assertJsonPath('byCurrency.USD.total_owed', 700);
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/settlements/summary?currency=USD')
            ->assertOk()
            ->assertJsonPath('currency', 'USD')
            ->assertJsonPath('total_owed', 700);
    }

    // ---- MEDIUM: verified-tier fail-closed add ----------------------

    public function test_verified_organizer_cannot_silently_add_unverified_method(): void
    {
        [$user, $organizer] = $this->makeVerifiedOrganizer();
        $this->addMethod($organizer);
        $this->mockResolve(null, throws: true);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '044', 'account_number' => '9876543210', 'is_default' => true,
                'current_password' => self::PASSWORD,
            ])->assertUnprocessable()->assertJsonValidationErrors('account_number');
        $this->assertSame(1, OrganizerPayoutMethod::where('organizer_id', $organizer->id)->count());
        $this->assertTrue(OrganizerPayoutMethod::where('organizer_id', $organizer->id)
            ->first()->is_default);
    }

    public function test_unverified_organizer_may_save_unverified_method_labelled(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $this->mockResolve(null, throws: true);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '058', 'account_number' => '0123456789',
            ])->assertCreated()
            ->assertJsonPath('verification_status', 'unverified');
    }

    // ---- LOW: retry pre-checks ---------------------------------------

    public function test_retry_prechecks_return_honest_422_instead_of_dispatch(): void
    {
        Queue::fake();

        // Unverified organizer: blocked with reason, nothing queued.
        [$user, $organizer] = $this->makeOrganizer();
        $this->addMethod($organizer);
        $payout = Payout::factory()->failed()->create([
            'organizer_id' => $organizer->id, 'retry_count' => 0, 'next_retry_at' => null]);
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/payouts/{$payout->id}/retry")
            ->assertUnprocessable()
            ->assertJsonPath('error', 'organizer_unverified');
        Queue::assertNothingPushed();

        // Fraud hold.
        [$user2, $organizer2] = $this->makeVerifiedOrganizer(['fraud_hold' => true]);
        $this->addMethod($organizer2);
        $payout2 = Payout::factory()->failed()->create([
            'organizer_id' => $organizer2->id, 'retry_count' => 0, 'next_retry_at' => null]);
        $this->actingAs($user2, 'sanctum')
            ->postJson("/api/organizer/payouts/{$payout2->id}/retry")
            ->assertUnprocessable()
            ->assertJsonPath('error', 'organizer_fraud_hold');
        Queue::assertNothingPushed();

        // Cooling-off destination.
        [$user3, $organizer3] = $this->makeVerifiedOrganizer();
        $this->addMethod($organizer3, ['payout_available_at' => now()->addHours(48)]);
        $payout3 = Payout::factory()->failed()->create([
            'organizer_id' => $organizer3->id, 'retry_count' => 0, 'next_retry_at' => null]);
        $this->actingAs($user3, 'sanctum')
            ->postJson("/api/organizer/payouts/{$payout3->id}/retry")
            ->assertUnprocessable()
            ->assertJsonPath('error', 'payout_cooling_off');
        Queue::assertNothingPushed();

        // Eligible retry still dispatches.
        [$user4, $organizer4] = $this->makeVerifiedOrganizer();
        $this->addMethod($organizer4);
        $payout4 = Payout::factory()->failed()->create([
            'organizer_id' => $organizer4->id, 'retry_count' => 0, 'next_retry_at' => null]);
        $this->actingAs($user4, 'sanctum')
            ->postJson("/api/organizer/payouts/{$payout4->id}/retry")
            ->assertOk()
            ->assertJsonPath('message', 'Retry dispatched.');
        Queue::assertPushed(\App\Features\Payment\Jobs\ProcessOrganizerPayoutJob::class);
    }

    // ---- Prod 2026-12-30: payout-method store 25P02 -------------

    public function test_store_runs_no_schema_introspection_and_sets_first_default(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $this->mockResolve('Adewale Bello');

        $queries = [];
        DB::listen(function ($query) use (&$queries) {
            $queries[] = strtolower($query->sql);
        });
        $response = $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '058', 'bank_name' => 'GTBank',
                'account_number' => '0123456789',
            ]);
        $response->assertCreated()
            ->assertJsonPath('account_number_last4', '6789')
            ->assertJsonPath('is_default', true);

        // The saving hook / tombstone must not introspect schema:
        // that query was the 25P02 surface inside the old explicit
        // transaction on the Neon pooler.
        foreach ($queries as $sql) {
            $introspects = str_contains($sql, 'pg_attribute')
                || str_contains($sql, 'information_schema')
                || str_contains($sql, 'sqlite_master')
                || str_contains($sql, 'pragma');
            if ($introspects) {
                $this->assertStringNotContainsString('organizer_payout_methods', $sql);
                $this->assertStringNotContainsString("'organizers'", $sql);
            }
        }
        $this->assertNotNull($organizer->fresh()->payout_method_ever_added_at);
    }

    public function test_store_switching_default_unsets_previous_default(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $first = $this->addMethod($organizer);
        $organizer->markPayoutMethodEverAdded();
        $this->mockResolve('Adewale Bello');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '044', 'account_number' => '9876543210',
                'is_default' => true, 'current_password' => self::PASSWORD,
            ])->assertCreated()
            ->assertJsonPath('is_default', true)
            ->assertJsonPath('account_number_last4', '3210');

        $this->assertFalse((bool) $first->fresh()->is_default);
        $this->assertSame(1, OrganizerPayoutMethod::where('organizer_id', $organizer->id)
            ->where('is_default', true)->count());
    }
}

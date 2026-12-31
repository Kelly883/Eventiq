<?php

namespace Tests\Feature;

use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Account-name auto-resolve for the payout bank form
 * (POST /api/organizer/payout-methods/resolve-account). Read-only:
 * creates no payout method, moves no money. Gateway is mocked; no
 * live calls. Every resolve requires the current password before
 * any gateway lookup and returns a masked name only (audit
 * 2026-12-30 #10/#11 name-probing guard).
 */
class ResolvePayoutAccountTest extends TestCase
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
    private function makeOrganizer(): array
    {
        $user = User::factory()->create([
            'role' => 'organizer',
            'role_id' => Role::where('name', 'organizer')->value('id'),
        ]);
        $user->roles()->syncWithoutDetaching([Role::where('name', 'organizer')->value('id')]);
        $user->forceFill(['passwordHash' => Hash::make(self::PASSWORD)])->save();
        $organizer = Organizer::create([
            'user_id' => $user->id,
            'userId' => $user->id,
            'displayName' => $user->name,
            'email' => $user->email,
            'verificationStatus' => 'unverified',
            'currency' => 'NGN',
            'isPublic' => true,
        ]);

        return [$user, $organizer];
    }

    private function payload(array $overrides = []): array
    {
        return array_merge([
            'gateway' => 'paystack',
            'bank_code' => '058',
            'account_number' => '0123456789',
        ], $overrides);
    }

    public function test_first_account_resolves_name_via_selected_gateway_without_creating_method(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->once()
            ->with('flutterwave', '0123456789', '058')
            ->andReturn(['account_name' => 'ADEWALE BELLO']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        // First-ever account: password still required, gateway
        // untouched without it (once() above allows only one call).
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $this->payload(['gateway' => 'flutterwave']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('current_password');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $this->payload([
                'gateway' => 'flutterwave',
                'current_password' => self::PASSWORD,
            ]))
            ->assertOk()
            ->assertJson([
                // Masked initials only — never the full holder name.
                'account_name' => 'A. B.',
                'account_name_masked' => true,
                'verified' => true,
                'gateway' => 'flutterwave',
                'bank_code' => '058',
                'account_number_last4' => '6789',
            ])
            ->assertJsonMissing(['account_number' => '0123456789']);

        $this->assertSame(0, OrganizerPayoutMethod::where('organizer_id', $organizer->id)->count());
    }

    public function test_validation_rejects_short_account_and_unknown_gateway(): void
    {
        [$user] = $this->makeOrganizer();
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldNotReceive('resolveBankAccount');
        $this->app->instance(PaymentGatewayService::class, $mock);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $this->payload(['account_number' => '012345678']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('account_number');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $this->payload(['gateway' => 'stripe']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('gateway');
    }

    public function test_change_requires_password_before_any_gateway_lookup(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        OrganizerPayoutMethod::create([
            'organizer_id' => $organizer->id,
            'bank_code' => '058',
            'bank_name' => 'GTBank',
            'account_number' => '0123456789',
            'account_name' => 'Adewale Bello',
            'is_default' => true,
            'verification_status' => 'verified',
            'verified_at' => now(),
        ]);
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->once()
            ->with('paystack', '9876543210', '044')
            ->andReturn(['account_name' => 'NEW ACCOUNT']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        $change = $this->payload(['bank_code' => '044', 'account_number' => '9876543210']);

        // No password and wrong password: refused, gateway untouched
        // (the once() expectation above only allows the final call).
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $change)
            ->assertUnprocessable()
            ->assertJsonValidationErrors('current_password');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $change + ['current_password' => 'wrong'])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('current_password');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $change + ['current_password' => self::PASSWORD])
            ->assertOk()
            ->assertJson(['account_name' => 'N. A.', 'account_name_masked' => true, 'verified' => true]);
    }

    public function test_unresolvable_account_is_422(): void
    {
        [$user] = $this->makeOrganizer();
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->once()
            ->andThrow(new \RuntimeException('Paystack could not resolve this bank account.'));
        $this->app->instance(PaymentGatewayService::class, $mock);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $this->payload(['current_password' => self::PASSWORD]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('account_number');
    }

    public function test_unconfigured_gateway_is_503_not_a_fake_pass(): void
    {
        [$user] = $this->makeOrganizer();
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->once()
            ->andThrow(new \RuntimeException('Paystack is not configured.'));
        $this->app->instance(PaymentGatewayService::class, $mock);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $this->payload(['current_password' => self::PASSWORD]))
            ->assertStatus(503)
            ->assertJson(['error' => 'gateway_not_configured']);
    }

    public function test_unauthenticated_and_non_organizer_are_refused(): void
    {
        $this->postJson('/api/organizer/payout-methods/resolve-account', $this->payload())
            ->assertUnauthorized();

        $attendee = User::factory()->create([
            'role' => 'attendee',
            'role_id' => Role::where('name', 'attendee')->value('id'),
        ]);
        $attendee->roles()->syncWithoutDetaching([Role::where('name', 'attendee')->value('id')]);

        $this->actingAs($attendee, 'sanctum')
            ->postJson('/api/organizer/payout-methods/resolve-account', $this->payload())
            ->assertForbidden();
    }
}

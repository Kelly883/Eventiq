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
 * Verify-gateway mismatch (found by the 2026-12-30 organizer
 * form-submit audit): the Verify button used the add-form gateway
 * selector, so verifying a Flutterwave account while Paystack was
 * selected probed the wrong gateway. The gateway is now stored on
 * the payout method at add time and Verify always uses the stored
 * one; legacy rows with no stored gateway require an explicit
 * per-method choice (no silent Paystack default) and persist it on
 * success. Gateway resolution is mocked; no live calls, no payout.
 */
class VerifyPayoutGatewayTest extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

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
        $user->forceFill(['passwordHash' => Hash::make('secret-password')])->save();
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

    private function addMethod(Organizer $organizer, array $attrs = []): OrganizerPayoutMethod
    {
        return OrganizerPayoutMethod::create(array_merge([
            'organizer_id' => $organizer->id,
            'bank_code' => '058',
            'bank_name' => 'GTBank',
            'account_number' => '0123456789',
            'account_name' => 'Adewale Bello',
            'is_default' => true,
            'verification_status' => 'unverified',
        ], $attrs));
    }

    public function test_add_stores_the_gateway_that_resolved_the_account(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->once()
            ->with('flutterwave', '0123456789', '058')
            ->andReturn(['account_name' => 'ADEWALE BELLO']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '058', 'bank_name' => 'GTBank',
                'account_number' => '0123456789', 'gateway' => 'flutterwave',
            ])
            ->assertCreated()
            ->assertJsonPath('gateway', 'flutterwave')
            ->assertJsonPath('verification_status', 'verified');

        $this->assertSame('flutterwave',
            OrganizerPayoutMethod::where('organizer_id', $organizer->id)->value('gateway'));
    }

    public function test_verify_uses_stored_gateway_not_the_request_gateway(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $method = $this->addMethod($organizer, ['gateway' => 'flutterwave']);
        $mock = Mockery::mock(PaymentGatewayService::class);
        // Stored Flutterwave wins even though the caller (older UI /
        // add-form selector) says Paystack.
        $mock->shouldReceive('resolveBankAccount')
            ->once()
            ->with('flutterwave', '0123456789', '058')
            ->andReturn(['account_name' => 'ADEWALE BELLO']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/payout-methods/{$method->id}/verify", ['gateway' => 'paystack'])
            ->assertOk()
            ->assertJsonPath('gateway', 'flutterwave')
            ->assertJsonPath('verification_status', 'verified');

        $this->assertSame('flutterwave', $method->fresh()->gateway);
    }

    public function test_legacy_method_without_gateway_requires_explicit_choice_then_persists_it(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $method = $this->addMethod($organizer); // gateway null (legacy)
        $mock = Mockery::mock(PaymentGatewayService::class);
        // Exactly one gateway call: the explicit-choice retry. The
        // no-choice request must not probe any gateway (no silent
        // Paystack default).
        $mock->shouldReceive('resolveBankAccount')
            ->once()
            ->with('flutterwave', '0123456789', '058')
            ->andReturn(['account_name' => 'ADEWALE BELLO']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/payout-methods/{$method->id}/verify", [])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('gateway');
        $this->assertSame('unverified', $method->fresh()->verification_status);
        $this->assertNull($method->fresh()->gateway);

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/payout-methods/{$method->id}/verify", ['gateway' => 'flutterwave'])
            ->assertOk()
            ->assertJsonPath('gateway', 'flutterwave')
            ->assertJsonPath('verification_status', 'verified');

        $this->assertSame('flutterwave', $method->fresh()->gateway);
    }

    public function test_index_exposes_stored_gateway_and_null_for_legacy(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $this->addMethod($organizer, ['gateway' => 'paystack']);
        $this->addMethod($organizer, [
            'account_number' => '9876543210', 'is_default' => false,
        ]);

        $response = $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizer/payout-methods')
            ->assertOk();
        $gateways = collect($response->json('data'))->pluck('gateway')->all();
        $this->assertContains('paystack', $gateways);
        $this->assertContains(null, $gateways);
    }
}

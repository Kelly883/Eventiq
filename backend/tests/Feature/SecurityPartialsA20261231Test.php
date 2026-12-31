<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck;
use App\Features\OrganizerOnboarding\Services\OrganizerKycService;
use App\Features\Payment\Contracts\PaymentGatewayContract;
use App\Features\Payment\Jobs\ProcessPaystackWebhookJob;
use App\Features\Payment\Models\OrganizerPayout;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payment\Services\PayoutService;
use App\Features\Payment\Services\PaystackService;
use App\Features\Payment\Support\EventCompletionGate;
use App\Features\Payment\Support\GatewayResponseRedactor;
use App\Models\Event;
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
 * Residual partials from the 2026-12-30 audit reverify:
 * #10/#11 payout store/verify name oracle, #50 duplicate-race
 * downgrade, #51 revoke-then-approve resurrect, #57 recipient
 * names / raw failure_reason, #98 refund-status denylist,
 * #102/#104 payment-completion event gate. (#94 frontend.)
 */
class SecurityPartialsA20261231Test extends TestCase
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
        config(['organizer.kyc.provider' => 'sandbox']);
    }

    /** @return array{0: User, 1: Organizer} */
    private function makeOrganizer(array $attrs = [], string $role = 'organizer'): array
    {
        $user = User::factory()->create([
            'name' => 'Adewale Bello',
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
        ]);
        $user->roles()->syncWithoutDetaching([Role::where('name', $role)->value('id')]);
        $user->forceFill(['passwordHash' => Hash::make(self::PASSWORD)])->save();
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

    // ---- #10/#11 store/verify/index must not leak the full name ----

    public function test_payout_store_verify_and_index_return_masked_name_only(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')->twice()
            ->andReturn(['account_name' => 'VICTIM HOLDER NAME']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        // First-ever store: no password gate, but no full name either.
        $store = $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/payout-methods', [
                'bank_code' => '058', 'bank_name' => 'GTBank',
                'account_number' => '0123456789', 'gateway' => 'paystack',
            ])->assertCreated()
            ->assertJsonPath('account_name', 'V. H. N.')
            ->assertJsonPath('account_name_masked', true);
        $this->assertStringNotContainsString('VICTIM', $store->getContent());
        $methodId = $store->json('id');
        // Full name is still stored server-side for transfers.
        $this->assertSame('VICTIM HOLDER NAME',
            OrganizerPayoutMethod::findOrFail($methodId)->account_name);

        $index = $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizer/payout-methods')->assertOk()
            ->assertJsonPath('data.0.account_name', 'V. H. N.');
        $this->assertStringNotContainsString('VICTIM', $index->getContent());

        $verify = $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/payout-methods/{$methodId}/verify", [])
            ->assertOk()->assertJsonPath('account_name', 'V. H. N.');
        $this->assertStringNotContainsString('VICTIM', $verify->getContent());
        $this->assertSame($organizer->id, OrganizerPayoutMethod::findOrFail($methodId)->organizer_id);
    }

    // ---- #50 losing the duplicate race must not downgrade verified ----

    public function test_duplicate_race_loss_preserves_existing_verified_identity(): void
    {
        [, $organizer] = $this->tier1();
        $ownHash = OrganizerKycService::subjectHash('bvn', '12345678901');
        $organizer->forceFill([
            'kyc_status' => 'verified', 'identity_type' => 'bvn',
            'identity_hash' => $ownHash, 'identity_last4' => '8901',
            'identity_verified_at' => now(), 'identity_expires_at' => now()->addMonths(12),
            'verification_tier' => 2,
        ])->save();
        [, $winner] = $this->tier1();

        // Race: the other organizer claims the attempted identity
        // after our duplicate pre-check but before our pass lands
        // (check row created), so applyIdentityPass hits the
        // partial unique index.
        $attemptedHash = OrganizerKycService::subjectHash('bvn', '12345678902');
        $fired = false;
        OrganizerVerificationCheck::created(function ($check) use (&$fired, $winner, $attemptedHash, $organizer) {
            if (! $fired && $check->organizer_id === $organizer->id && $check->status === 'passed') {
                $fired = true;
                $winner->forceFill([
                    'kyc_status' => 'verified', 'identity_type' => 'bvn',
                    'identity_hash' => $attemptedHash, 'identity_last4' => '8902',
                    'identity_verified_at' => now(), 'identity_expires_at' => now()->addMonths(12),
                ])->save();
            }
        });

        $result = app(OrganizerKycService::class)->verifyIdentity(
            $organizer, 'bvn', '12345678902', 'Adewale Bello', '1990-05-01');

        $this->assertTrue($fired, 'race hook must have fired');
        $this->assertSame('manual_review', $result['status']);
        $fresh = $organizer->fresh();
        $this->assertSame('verified', $fresh->kyc_status, 'race loss must not downgrade');
        $this->assertSame($ownHash, $fresh->identity_hash);
        $this->assertSame(2, (int) $fresh->verification_tier);
    }

    // ---- #51 approve after revoke must not resurrect ----

    public function test_approve_after_identity_revoke_is_refused(): void
    {
        [$user, $organizer] = $this->tier1();
        $this->actingAs($user, 'sanctum')->postJson('/api/organizers/me/verification/identity', [
            'type' => 'bvn', 'number' => '12345679999', 'legalName' => 'Adewale Bello',
            'dateOfBirth' => '1990-05-01', 'consent' => true,
        ])->assertStatus(202);
        $check = OrganizerVerificationCheck::where('status', 'manual_review')->firstOrFail();

        [$admin] = $this->makeOrganizer([], 'admin');
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification", [
                'action' => 'revoke_identity', 'reason' => 'Fraud confirmed.',
            ])->assertOk();
        $this->assertSame('revoked', $organizer->fresh()->kyc_status);

        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification-checks/{$check->id}/review",
                ['decision' => 'approve', 'reason' => 'looks fine'])
            ->assertStatus(422);
        $fresh = $organizer->fresh();
        $this->assertSame('revoked', $fresh->kyc_status, 'approve must not resurrect revoked identity');
        $this->assertNull($fresh->identity_hash);
        $this->assertSame('manual_review', $check->fresh()->status);
    }

    public function test_approve_after_kyb_revoke_is_refused(): void
    {
        [, $organizer] = $this->tier1([
            'kyc_status' => 'verified', 'verification_tier' => 2,
            'kyb_status' => 'revoked',
        ]);
        $check = OrganizerVerificationCheck::create([
            'organizer_id' => $organizer->id, 'type' => 'business_kyb',
            'provider' => 'sandbox', 'status' => 'manual_review',
            'subject_hash' => OrganizerKycService::subjectHash('cac', '1234567'),
            'subject_last4' => '4567', 'result_code' => 'sandbox_manual_review',
            'metadata' => ['business_name' => 'Bello Events'],
        ]);

        try {
            app(OrganizerKycService::class)->reviewCheck($check, 'approve', 'ok', 'admin-1');
            $this->fail('approve after KYB revoke must be refused');
        } catch (\Illuminate\Validation\ValidationException) {
            $this->assertSame('revoked', $organizer->fresh()->kyb_status);
            $this->assertSame('manual_review', $check->fresh()->status);
        }
    }

    // ---- #57 recipient names + raw failure_reason ----

    public function test_gateway_redactor_and_failure_reason_scrub_recipient_names(): void
    {
        $redacted = GatewayResponseRedactor::redact([
            'data' => [
                'recipient' => ['name' => 'Victim Holder', 'account_name' => 'Victim Holder'],
                'details' => ['account_number' => '0123456789', 'full_name' => 'Victim Holder'],
                'bank_name' => 'GTBank',
            ],
        ]);
        $this->assertSame('[redacted]', $redacted['data']['recipient']['account_name']);
        $this->assertSame('[redacted]', $redacted['data']['details']['full_name']);
        $this->assertSame('GTBank', $redacted['data']['bank_name']);

        $safe = PayoutService::sanitizeFailureReason(
            'Transfer to Victim Holder (0123456789) failed for victim@example.com',
            ['Victim Holder']);
        $this->assertStringNotContainsString('Victim Holder', $safe);
        $this->assertStringNotContainsString('0123456789', $safe);
        $this->assertStringNotContainsString('victim@example.com', $safe);
        $this->assertStringContainsString('***6789', $safe);
    }

    public function test_payout_failure_persists_no_recipient_name_or_account_number(): void
    {
        [, $organizer] = $this->makeOrganizer([
            'verificationStatus' => 'verified',
            'paystack_connect_status' => 'enabled',
            'paystack_subaccount_code' => 'SUB_test',
            'paystack_recipient_code' => 'RCP_test',
        ]);
        $gateway = Mockery::mock(PaymentGatewayService::class);
        $gateway->shouldReceive('initiatePayout')->once()->andReturn([
            'status' => 'failed',
            'message' => 'Recipient Victim Holder account 0123456789 rejected',
            'data' => ['recipient' => ['name' => 'Victim Holder',
                'details' => ['account_number' => '0123456789', 'account_name' => 'Victim Holder']]],
        ]);
        $payout = (new PayoutService($gateway))->initiateOrganizerPayout(
            $organizer, 100.00, 'paystack',
            ['account_number' => '0123456789', 'bank_code' => '058', 'account_name' => 'Victim Holder'],
            'Payout', 'partials-a-57');

        $stored = OrganizerPayout::findOrFail($payout->id);
        $blob = json_encode([$stored->failure_reason, $stored->metadata]);
        $this->assertStringNotContainsString('Victim Holder', $blob);
        $this->assertStringNotContainsString('0123456789', $blob);
        $this->assertStringContainsString('6789', $blob); // last4 kept
    }

    public function test_payout_exception_persists_sanitized_reason_only(): void
    {
        [, $organizer] = $this->makeOrganizer([
            'verificationStatus' => 'verified',
            'paystack_connect_status' => 'enabled',
            'paystack_subaccount_code' => 'SUB_test',
            'paystack_recipient_code' => 'RCP_test',
        ]);
        $gateway = Mockery::mock(PaymentGatewayService::class);
        $gateway->shouldReceive('initiatePayout')->once()
            ->andThrow(new \RuntimeException('Gateway: Victim Holder 0123456789 declined'));
        try {
            (new PayoutService($gateway))->initiateOrganizerPayout(
                $organizer, 100.00, 'paystack',
                ['account_number' => '0123456789', 'bank_code' => '058', 'account_name' => 'Victim Holder'],
                'Payout', 'partials-a-57-exc');
            $this->fail('gateway exception must propagate');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('Victim Holder', $e->getMessage()); // caller sees original
        }
        $stored = OrganizerPayout::where('payout_idempotency_key', 'partials-a-57-exc')->firstOrFail();
        $this->assertStringNotContainsString('Victim Holder', (string) $stored->failure_reason);
        $this->assertStringNotContainsString('0123456789', (string) $stored->failure_reason);
    }

    // ---- #98 refund status allowlist ----

    public function test_flutterwave_unknown_refund_status_is_not_adopted_or_reissued(): void
    {
        foreach (['error', 'declined', 'unknown-state', ''] as $i => $status) {
            $client = Mockery::mock(PaymentGatewayContract::class);
            $client->shouldReceive('findRefundByReference')->once()->andReturn([
                'id' => 10 + $i, 'amount_refunded' => 5000, 'status' => $status,
            ]);
            $client->shouldNotReceive('refund');
            try {
                app(PaymentGatewayService::class)->executeGatewayRefund(
                    'flutterwave', '999', 5000.00, 'test', 'rfnd-partials-'.$i, client: $client);
                $this->fail("status '{$status}' must not be adopted");
            } catch (\RuntimeException $e) {
                $this->assertStringContainsString('unrecognized status', $e->getMessage());
            }
        }
    }

    public function test_completed_refund_adopted_and_failed_refund_reissued(): void
    {
        $client = Mockery::mock(PaymentGatewayContract::class);
        $client->shouldReceive('findRefundByReference')->once()->andReturn([
            'id' => 42, 'amount_refunded' => 5000, 'status' => 'completed',
        ]);
        $client->shouldNotReceive('refund');
        $adopted = app(PaymentGatewayService::class)->executeGatewayRefund(
            'flutterwave', '999', 5000.00, 'test', 'rfnd-partials-done', client: $client);
        $this->assertSame(42, $adopted['id']);

        // Pending = refund committed at gateway; adopting it (not
        // re-issuing) is the crash-retry double-refund guard.
        $clientPending = Mockery::mock(PaymentGatewayContract::class);
        $clientPending->shouldReceive('findRefundByReference')->once()->andReturn([
            'id' => 45, 'amount_refunded' => 5000, 'status' => 'pending',
        ]);
        $clientPending->shouldNotReceive('refund');
        $pending = app(PaymentGatewayService::class)->executeGatewayRefund(
            'flutterwave', '999', 5000.00, 'test', 'rfnd-partials-pending', client: $clientPending);
        $this->assertSame(45, $pending['id']);

        $client2 = Mockery::mock(PaymentGatewayContract::class);
        $client2->shouldReceive('findRefundByReference')->once()->andReturn([
            'id' => 43, 'amount_refunded' => 5000, 'status' => 'failed',
        ]);
        $client2->shouldReceive('refund')->once()
            ->andReturn(['id' => 44, 'status' => 'completed']);
        $reissued = app(PaymentGatewayService::class)->executeGatewayRefund(
            'flutterwave', '999', 5000.00, 'test', 'rfnd-partials-failed', client: $client2);
        $this->assertSame(44, $reissued['id']);
    }

    // ---- #102/#104 completion gate ----

    public function test_event_completion_gate_states(): void
    {
        $published = Event::factory()->create(['status' => 'published']);
        $cancelled = Event::factory()->create(['status' => 'cancelled']);
        $deleted = Event::factory()->create(['status' => 'published']);
        $deleted->delete();
        $this->assertTrue(EventCompletionGate::eventIsSaleable($published->id));
        $this->assertFalse(EventCompletionGate::eventIsSaleable($cancelled->id));
        $this->assertFalse(EventCompletionGate::eventIsSaleable($deleted->id));
        $this->assertFalse(EventCompletionGate::eventIsSaleable(999999));
        $this->assertTrue(EventCompletionGate::eventIsSaleable(null));
    }

    public function test_payment_success_on_cancelled_event_auto_refunds_not_fulfils(): void
    {
        $this->assertCancelledOrDeletedEventRefunds('cancelled');
    }

    public function test_payment_success_on_deleted_event_auto_refunds_not_fulfils(): void
    {
        $this->assertCancelledOrDeletedEventRefunds('deleted');
    }

    private function assertCancelledOrDeletedEventRefunds(string $kind): void
    {
        $user = User::factory()->create();
        $event = Event::factory()->create([
            'status' => $kind === 'cancelled' ? 'cancelled' : 'published',
        ]);
        if ($kind === 'deleted') {
            $event->delete();
        }
        $reference = 'ref_partials_'.$kind;
        $order = Order::create([
            'user_id' => $user->id, 'event_id' => $event->id, 'status' => 'pending',
            'total_amount' => 5000.00, 'currency' => 'NGN',
            'payment_gateway' => 'paystack', 'payment_intent_id' => $reference,
        ]);
        $payment = Payment::create([
            'order_id' => $order->id, 'user_id' => $user->id, 'event_id' => $event->id,
            'gateway' => 'paystack', 'reference' => $reference,
            'gateway_reference' => $reference, 'amount' => 5000.00,
            'currency' => 'NGN', 'status' => 'pending',
        ]);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyTransaction')->with($reference)->andReturn([
            'data' => ['id' => 777, 'reference' => $reference, 'status' => 'success',
                'amount' => 500000, 'currency' => 'NGN'],
        ]);
        $paystack->shouldReceive('refund')->once()
            ->andReturn(['id' => 888, 'status' => 'processed', 'amount' => 500000]);

        (new ProcessPaystackWebhookJob([
            'event' => 'charge.success',
            'data' => ['id' => 'evt_'.$kind, 'reference' => $reference,
                'status' => 'success', 'amount' => 500000, 'currency' => 'NGN'],
        ]))->handle($paystack);

        $this->assertSame('refunded', $order->fresh()->status, 'order must not complete');
        $this->assertSame('refunded', $payment->fresh()->status->value);
        $this->assertSame(0, $order->tickets()->count(), 'no tickets for unavailable event');
    }
}

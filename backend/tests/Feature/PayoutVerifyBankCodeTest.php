<?php

namespace Tests\Feature;

use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Features\Payment\Support\BankCodes;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Payout Verify failure (2027-01-01, Kelechi's OPay account):
 * Paystack /bank/resolve rejected bank_code 100004 with
 * "Unknown bank code". Paystack's own bank list codes OPay as
 * 999992 and PalmPay as 999991 (same as Flutterwave); 100004 /
 * 100033 are NIP institution codes from other directories.
 * Aliases normalise to the gateway code at resolve/transfer
 * time. Gateway HTTP is faked; no live calls, no payout.
 */
class PayoutVerifyBankCodeTest extends TestCase
{
    use RefreshDatabase;

    public function test_bank_code_aliases_translate_both_ways_and_pass_through(): void
    {
        $this->assertSame('999992', BankCodes::forGateway('paystack', '999992')); // OPay, Paystack list code
        $this->assertSame('999992', BankCodes::forGateway('paystack', '100004')); // NIP alias normalised
        $this->assertSame('999992', BankCodes::forGateway('flutterwave', '100004'));
        $this->assertSame('999991', BankCodes::forGateway('paystack', '999991')); // PalmPay, Paystack list code
        $this->assertSame('999991', BankCodes::forGateway('paystack', '100033')); // NIP alias normalised
        $this->assertSame('999991', BankCodes::forGateway('flutterwave', '100033'));
        $this->assertSame('058', BankCodes::forGateway('paystack', '058'));
        $this->assertSame('058', BankCodes::forGateway('flutterwave', ' 058 '));
    }

    public function test_paystack_resolve_sends_paystack_list_opay_code(): void
    {
        Http::fake(['api.paystack.co/bank/resolve*' => Http::response([
            'status' => true,
            'data' => ['account_name' => 'KELECHI EXAMPLE', 'account_number' => '0123455254'],
        ])]);

        $resolved = (new PaystackService('pk_test', 'sk_test'))
            ->resolveBankAccount('0123455254', '999992');

        $this->assertSame('KELECHI EXAMPLE', $resolved['account_name']);
        Http::assertSent(fn (Request $r) => str_contains($r->url(), 'bank_code=999992'));
    }

    public function test_flutterwave_resolve_sends_flutterwave_opay_code(): void
    {
        Http::fake(['api.flutterwave.com/v3/accounts/resolve' => Http::response([
            'status' => 'success',
            'data' => ['account_name' => 'KELECHI EXAMPLE'],
        ])]);

        $resolved = (new FlutterwaveService('pk_test', 'sk_test'))
            ->resolveBankAccount('0123455254', '100004');

        $this->assertSame('KELECHI EXAMPLE', $resolved['account_name']);
        Http::assertSent(fn (Request $r) => ($r['account_bank'] ?? null) === '999992');
    }

    public function test_paystack_transfer_recipient_uses_paystack_list_opay_code(): void
    {
        Http::fake([
            'api.paystack.co/transferrecipient' => Http::response([
                'status' => true, 'data' => ['recipient_code' => 'RCP_test'],
            ]),
            'api.paystack.co/transfer' => Http::response([
                'status' => true, 'data' => ['reference' => 'pay_test', 'status' => 'success'],
            ]),
        ]);

        (new PaystackService('pk_test', 'sk_test'))->transfer(1000.0, [
            'account_name' => 'KELECHI EXAMPLE',
            'account_number' => '0123455254',
            'bank_code' => '999992',
        ], 'Payout', 'pay_test');

        Http::assertSent(fn (Request $r) => str_contains($r->url(), '/transferrecipient')
            && ($r['bank_code'] ?? null) === '999992');
    }

    public function test_stored_opay_method_verifies_via_paystack_without_readd(): void
    {
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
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
        // Exactly the screenshot shape: OPay code 999992,
        // stored gateway Paystack, not verified, default.
        $method = OrganizerPayoutMethod::create([
            'organizer_id' => $organizer->id,
            'bank_code' => '999992',
            'bank_name' => 'OPay',
            'account_number' => '0123455254',
            'account_name' => null,
            'gateway' => 'paystack',
            'is_default' => true,
            'verification_status' => 'unverified',
        ]);

        Http::fake(['api.paystack.co/bank/resolve*' => Http::response([
            'status' => true,
            'data' => ['account_name' => 'KELECHI EXAMPLE', 'account_number' => '0123455254'],
        ])]);
        $this->app->instance(PaymentGatewayService::class, new PaymentGatewayService(
            new PaystackService('pk_test', 'sk_test'),
            new FlutterwaveService('pk_test', 'sk_test'),
        ));

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/payout-methods/{$method->id}/verify", [])
            ->assertOk()
            ->assertJsonPath('verification_status', 'verified')
            ->assertJsonPath('gateway', 'paystack');

        Http::assertSent(fn (Request $r) => str_contains($r->url(), 'bank_code=999992'));
        $this->assertSame('verified', $method->fresh()->verification_status);
    }
}

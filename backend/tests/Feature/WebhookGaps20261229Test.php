<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Payment\Models\Transaction;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\OrganizerProfile\Services\OrganizerNotificationService;
use App\Features\Payment\Services\PaystackService;
use App\Models\User;
use App\Services\CaptchaService;
use App\Services\VirusScanning\ScanResult;
use App\Services\VirusScanning\VirusScanner;
use App\Services\VirusScanning\VirusTotalScanner;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Mockery;
use Tests\TestCase;

class WebhookGaps20261229Test extends TestCase
{
    use RefreshDatabase;

    private function seedOrder(string $gateway, string $reference, string $orderStatus = 'pending', string $paymentStatus = 'pending'): array
    {
        $user = User::factory()->create();
        $order = Order::create([
            'user_id' => $user->id,
            'status' => $orderStatus,
            'total_amount' => 5000,
            'currency' => 'NGN',
            'payment_gateway' => $gateway,
            'payment_intent_id' => $reference,
        ]);
        $payment = Payment::create([
            'order_id' => $order->id,
            'user_id' => $user->id,
            'gateway' => $gateway,
            'gateway_reference' => $reference,
            'amount' => 5000,
            'currency' => 'NGN',
            'status' => $paymentStatus,
        ]);

        return [$user, $order, $payment];
    }

    public function test_unified_paystack_success_writes_transaction_and_only_matched_payment(): void
    {
        Queue::fake();
        [, $order, $payment] = $this->seedOrder('paystack', 'ref-unified-1');
        $other = Payment::create([
            'order_id' => $order->id,
            'user_id' => $order->user_id,
            'gateway' => 'paystack',
            'gateway_reference' => 'ref-other',
            'amount' => 5000,
            'currency' => 'NGN',
            'status' => 'pending',
        ]);
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->with('ref-unified-1')->andReturn([
            'data' => ['id' => 101, 'reference' => 'ref-unified-1', 'status' => 'success', 'amount' => 500000, 'currency' => 'NGN'],
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['id' => 101, 'reference' => 'ref-unified-1'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('completed', $order->fresh()->status);
        $this->assertSame('success', $payment->fresh()->status->value);
        $this->assertSame('pending', $other->fresh()->status->value);
        $this->assertDatabaseHas('transactions', [
            'reference' => 'ref-unified-1',
            'gateway' => 'paystack',
            'status' => 'success',
        ]);
    }

    public function test_payment_without_user_id_uses_order_user_for_transaction_ledger(): void
    {
        // CI #949/#950 Postgres failure: payments.user_id is nullable
        // and seeded/legacy rows may carry none, while the ledger
        // insert used it verbatim and violated transactions.user_id
        // NOT NULL on Postgres (SQLite test schema was nullable, so
        // SQLite stayed green). The order's user must be used.
        Queue::fake();
        [$user, $order, $payment] = $this->seedOrder('paystack', 'ref-nouser-1');
        $payment->forceFill(['user_id' => null])->save();
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->with('ref-nouser-1')->andReturn([
            'data' => ['id' => 103, 'reference' => 'ref-nouser-1', 'status' => 'success', 'amount' => 500000, 'currency' => 'NGN'],
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['id' => 103, 'reference' => 'ref-nouser-1'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('completed', $order->fresh()->status);
        $this->assertDatabaseHas('transactions', [
            'reference' => 'ref-nouser-1',
            'user_id' => $user->id,
            'status' => 'success',
        ]);
    }

    public function test_guest_order_without_any_user_still_writes_transaction_ledger(): void
    {
        Queue::fake();
        [, $order, $payment] = $this->seedOrder('paystack', 'ref-guest-1');
        $order->forceFill(['user_id' => null])->save();
        $payment->forceFill(['user_id' => null])->save();
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->with('ref-guest-1')->andReturn([
            'data' => ['id' => 104, 'reference' => 'ref-guest-1', 'status' => 'success', 'amount' => 500000, 'currency' => 'NGN'],
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['id' => 104, 'reference' => 'ref-guest-1'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('completed', $order->fresh()->status);
        $transaction = Transaction::where('reference', 'ref-guest-1')->first();
        $this->assertNotNull($transaction);
        $this->assertNull($transaction->user_id);
        $this->assertSame('success', $transaction->status->value);
    }

    public function test_completed_order_with_pending_payment_heals_on_redelivery(): void
    {
        Queue::fake();
        [, $order, $payment] = $this->seedOrder('paystack', 'ref-heal-1', 'completed', 'pending');
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->andReturn([
            'data' => ['id' => 102, 'reference' => 'ref-heal-1', 'status' => 'success', 'amount' => 500000, 'currency' => 'NGN'],
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['id' => 102, 'reference' => 'ref-heal-1'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('success', $payment->fresh()->status->value);
        $this->assertNotNull(Transaction::where('reference', 'ref-heal-1')->first());
    }

    public function test_flutterwave_missing_transaction_id_verifies_by_reference(): void
    {
        Queue::fake();
        [, $order, $payment] = $this->seedOrder('flutterwave', 'ref-flw-1');
        $flutterwave = Mockery::mock(FlutterwaveService::class);
        $flutterwave->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $flutterwave->shouldReceive('verifyByReference')->with('ref-flw-1')->andReturn([
            'data' => ['id' => 201, 'tx_ref' => 'ref-flw-1', 'status' => 'successful', 'amount' => 5000, 'currency' => 'NGN'],
        ]);
        $this->app->instance(FlutterwaveService::class, $flutterwave);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.completed',
            'data' => ['tx_ref' => 'ref-flw-1'],
        ], ['verif-hash' => 'valid'])->assertOk();

        $this->assertSame('completed', $order->fresh()->status);
        $this->assertSame('success', $payment->fresh()->status->value);
    }

    public function test_missing_payment_row_is_created_and_completed(): void
    {
        Queue::fake();
        $user = User::factory()->create();
        $order = Order::create([
            'user_id' => $user->id, 'status' => 'pending', 'total_amount' => 5000,
            'currency' => 'NGN', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'ref-missing-payment',
        ]);
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->andReturn([
            'data' => ['id' => 103, 'reference' => 'ref-missing-payment', 'status' => 'success', 'amount' => 500000, 'currency' => 'NGN'],
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['id' => 103, 'reference' => 'ref-missing-payment'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertDatabaseHas('payments', [
            'order_id' => $order->id,
            'gateway_reference' => 'ref-missing-payment',
            'status' => 'success',
        ]);
        $this->assertDatabaseHas('transactions', ['reference' => 'ref-missing-payment', 'status' => 'success']);
    }

    public function test_non_charge_event_is_acknowledged_without_verification(): void
    {
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldNotReceive('verifyTransaction');
        $this->app->instance(PaystackService::class, $paystack);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'transfer.success',
            'data' => ['reference' => 'transfer-ref'],
        ], ['x-paystack-signature' => 'valid'])
            ->assertOk()->assertJson(['received' => true]);
    }

    public function test_notification_failure_does_not_fail_completed_webhook(): void
    {
        Queue::fake();
        [, $order] = $this->seedOrder('paystack', 'ref-notify-fails');
        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->andReturn([
            'data' => ['id' => 104, 'reference' => 'ref-notify-fails', 'status' => 'success', 'amount' => 500000, 'currency' => 'NGN'],
        ]);
        $this->app->instance(PaystackService::class, $paystack);
        $notifications = Mockery::mock(OrganizerNotificationService::class);
        $notifications->shouldReceive('notifyPaymentSuccess')->andThrow(new \RuntimeException('mail down'));
        $this->app->instance(OrganizerNotificationService::class, $notifications);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['id' => 104, 'reference' => 'ref-notify-fails'],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('completed', $order->fresh()->status);
    }

    public function test_sandbox_proof_refund_lookup_is_gateway_scoped_on_transaction_id_collision(): void
    {
        // Sandbox proof: both gateways use bare numeric transaction
        // ids, so the same id can exist on a Paystack payment and a
        // Flutterwave payment. A Flutterwave refund.completed that
        // carries only tx_id must refund the Flutterwave order and
        // leave the colliding Paystack order untouched.
        [, $paystackOrder, $paystackPayment] = $this->seedOrder('paystack', 'ref-collide-paystack', 'completed', 'success');
        [, $flutterwaveOrder, $flutterwavePayment] = $this->seedOrder('flutterwave', 'ref-collide-flutterwave', 'completed', 'success');
        $paystackPayment->forceFill(['gateway_transaction_id' => '987654'])->save();
        $flutterwavePayment->forceFill(['gateway_transaction_id' => '987654'])->save();

        $flutterwave = Mockery::mock(FlutterwaveService::class);
        $flutterwave->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $this->app->instance(FlutterwaveService::class, $flutterwave);

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'refund.completed',
            'data' => [
                'id' => 555001,
                'tx_id' => 987654,
                'amount_refunded' => 5000,
                'status' => 'completed',
            ],
        ], ['verif-hash' => 'valid'])->assertOk();

        $this->assertSame('refunded', $flutterwaveOrder->fresh()->status);
        $this->assertSame('refunded', $flutterwavePayment->fresh()->status->value);
        $this->assertSame('completed', $paystackOrder->fresh()->status);
        $this->assertSame('success', $paystackPayment->fresh()->status->value);
        $this->assertSame(0.0, (float) ($paystackPayment->fresh()->refunded_amount ?? 0));
    }

    public function test_captcha_uses_config_and_validates_hostname(): void
    {
        config()->set('services.turnstile.enabled', true);
        config()->set('services.turnstile.secret', 'secret');
        config()->set('services.turnstile.hostnames', 'eventiq-frontend.onrender.com');
        Http::fake([
            'challenges.cloudflare.com/*' => Http::sequence()
                ->push(['success' => true, 'hostname' => 'eventiq-frontend.onrender.com'])
                ->push(['success' => true, 'hostname' => 'evil.example'])
                ->push(['success' => false, 'error-codes' => ['invalid-input-response']]),
        ]);

        $this->assertTrue(CaptchaService::verify('token', '127.0.0.1'));
        $this->assertFalse(CaptchaService::verify('token', '127.0.0.1'));
        $this->assertFalse(CaptchaService::verify('token', '127.0.0.1'));
    }

    public function test_scan_unavailable_is_not_clean_and_virustotal_429_fails_closed(): void
    {
        $this->assertFalse(ScanResult::unavailable('down')->isClean);
        config()->set('services.virustotal.api_key', 'key');
        Http::fake(['www.virustotal.com/*' => Http::response([], 429)]);
        $file = UploadedFile::fake()->image('avatar.jpg', 10, 10);
        $result = (new VirusTotalScanner)->scan($file);
        $this->assertSame('unavailable', $result->scannerEngine);
        $this->assertFalse($result->isClean);
    }

    public function test_avatar_upload_rejected_when_scanner_unavailable(): void
    {
        $user = User::factory()->create();
        $scanner = Mockery::mock(VirusScanner::class);
        $scanner->shouldReceive('scan')->andReturn(ScanResult::unavailable('down'));
        $this->app->instance(VirusScanner::class, $scanner);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/users/me/avatar', [
                'avatar' => UploadedFile::fake()->image('avatar.jpg', 20, 20),
            ])->assertStatus(503);
    }

    public function test_frontend_header_copies_stay_in_parity_and_report_only(): void
    {
        $render = file_get_contents(base_path('../render.yaml'));
        $vercel = file_get_contents(base_path('../frontend/vercel.json'));
        foreach ([$render, $vercel] as $contents) {
            $this->assertStringContainsString('Content-Security-Policy-Report-Only', $contents);
            $this->assertStringContainsString('report-to csp-endpoint', $contents);
            $this->assertStringContainsString('Reporting-Endpoints', $contents);
            $this->assertStringContainsString('camera=(self), microphone=(), geolocation=(), payment=(self)', $contents);
            $this->assertStringContainsString('max-age=31536000; includeSubDomains', $contents);
        }
        $this->assertStringNotContainsString('"key": "Content-Security-Policy"', $vercel);
    }
}

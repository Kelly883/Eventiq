<?php

namespace Tests\Feature;

use App\Features\Payment\Jobs\ProcessFlutterwaveWebhookJob;
use App\Features\Payment\Jobs\ProcessPaystackWebhookJob;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;

/**
 * Deprecated gateway-specific routes delegate to the unified handler
 * pinned to their gateway; they no longer dispatch divergent jobs.
 * Unknown references ack 200 (nothing to process), wrong/missing
 * gateway headers reject 401.
 */
class PaymentWebhookDispatchTest extends TestCase
{
    use RefreshDatabase;

    public function test_paystack_alias_delegates_to_unified_without_dispatching_legacy_job(): void
    {
        config()->set('payment.gateways.paystack.secret_key', 'test_paystack_secret');
        $payload = json_encode([
            'event' => 'charge.success',
            'data' => ['reference' => 'ord_test_123'],
        ], JSON_THROW_ON_ERROR);
        $signature = hash_hmac('sha512', $payload, 'test_paystack_secret');
        Queue::fake();

        $this->call('POST', '/api/payments/paystack/webhook', [], [], [], [
            'CONTENT_TYPE' => 'application/json',
            'HTTP_X_PAYSTACK_SIGNATURE' => $signature,
        ], $payload)->assertOk()->assertJson(['received' => true]);

        Queue::assertNotPushed(ProcessPaystackWebhookJob::class);
    }

    public function test_flutterwave_alias_delegates_to_unified_without_dispatching_legacy_job(): void
    {
        config()->set('payment.gateways.flutterwave.webhook_secret_hash', 'flw_hash');
        Queue::fake();

        $this->withHeaders(['verif-hash' => 'flw_hash'])
            ->postJson('/api/payments/flutterwave/webhook', [
                'event' => 'charge.completed',
                'data' => ['tx_ref' => 'ord_test_456'],
            ])->assertOk()->assertJson(['received' => true]);

        Queue::assertNotPushed(ProcessFlutterwaveWebhookJob::class);
    }

    public function test_alias_rejects_other_gateway_header(): void
    {
        config()->set('payment.gateways.flutterwave.webhook_secret_hash', 'flw_hash');

        $this->withHeaders(['verif-hash' => 'flw_hash'])
            ->postJson('/api/payments/paystack/webhook', [
                'event' => 'charge.completed',
                'data' => ['tx_ref' => 'ord_test_789'],
            ])->assertStatus(401);
    }
}

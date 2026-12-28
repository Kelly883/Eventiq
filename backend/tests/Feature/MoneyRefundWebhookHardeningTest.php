<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Checkout\Services\OrderFulfilmentService;
use App\Features\Payment\Jobs\ProcessFlutterwaveWebhookJob;
use App\Features\Payment\Jobs\ProcessPaystackWebhookJob;
use App\Features\Payment\Models\Transaction;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Features\Refunds\Jobs\ProcessRefundJob;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Money-path P0/P1 regressions:
 *  1. Refund/chargeback webhook must lock the TARGET order
 *     (whereKey), never the first order in the table.
 *  2. Gateway refunds persist a deterministic intent BEFORE the call
 *     and reconcile on crash/retry instead of double-refunding
 *     (approved refunds and late-payment auto-refunds alike).
 *  3. Webhook jobs never mark payment success before order
 *     completion/fulfilment, and late payments with exhausted
 *     inventory are auto-refunded in the job path.
 */
class MoneyRefundWebhookHardeningTest extends TestCase
{
    use MockeryPHPUnitIntegration;
    use RefreshDatabase;

    /** @return array{order: Order, payment: Payment, ticket: Ticket, tier: TicketTier, user: User} */
    private function makeOrderGraph(array $orderAttrs = [], array $paymentAttrs = [], bool $withTicket = true): array
    {
        $user = User::factory()->create();
        $event = Event::factory()->create(['currency' => 'NGN']);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id,
            'price' => 5000.00,
            'quantity' => 10,
            'sold_count' => 0,
            'currency' => 'NGN',
        ]);
        $reference = 'ref-' . Str::lower(Str::random(10));
        $order = Order::create(array_merge([
            'user_id' => $user->id,
            'event_id' => $event->id,
            'status' => 'completed',
            'total_amount' => 5000.00,
            'subtotal' => 5000.00,
            'currency' => 'NGN',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => $reference,
            'gateway_transaction_id' => 'trx_' . Str::lower(Str::random(10)),
            'billing_email' => $user->email,
        ], $orderAttrs));
        $payment = Payment::create(array_merge([
            'order_id' => $order->id,
            'user_id' => $user->id,
            'event_id' => $event->id,
            'payment_intent_id' => $order->payment_intent_id,
            'gateway_reference' => $order->payment_intent_id,
            'gateway_transaction_id' => $order->gateway_transaction_id,
            'amount' => 5000.00,
            'currency' => 'NGN',
            'status' => 'success',
            'gateway' => $order->payment_gateway,
        ], $paymentAttrs));
        $ticket = $withTicket ? Ticket::factory()->create([
            'order_id' => $order->id,
            'user_id' => $user->id,
            'event_id' => $event->id,
            'ticket_tier_id' => $tier->id,
            'status' => 'valid',
            'attendee_email' => $user->email,
        ]) : null;

        return ['order' => $order, 'payment' => $payment, 'ticket' => $ticket, 'tier' => $tier, 'user' => $user];
    }

    public function test_refund_and_chargeback_webhooks_affect_only_the_target_order(): void
    {
        Queue::fake();
        // Bystander FIRST: an unscoped lockForUpdate()->first() would
        // grab this order instead of the webhook's target.
        $bystander = $this->makeOrderGraph();
        $target = $this->makeOrderGraph();

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->twice()->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->never();
        $this->app->instance(PaystackService::class, $paystack);

        // Full refund for the TARGET order only.
        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'refund.processed',
            'data' => [
                'id' => 900001,
                'transaction_reference' => $target['order']->payment_intent_id,
                'reference' => 'rfnd_external_target',
                'amount' => 500000, // kobo
                'currency' => 'NGN',
                'status' => 'processed',
                'merchant_note' => 'customer_request',
            ],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('refunded', $target['order']->fresh()->status);
        $this->assertSame('refunded', $target['payment']->fresh()->status->value);
        $this->assertSame('void', $target['ticket']->fresh()->status);

        $this->assertSame('completed', $bystander['order']->fresh()->status);
        $this->assertSame('success', $bystander['payment']->fresh()->status->value);
        $this->assertSame('valid', $bystander['ticket']->fresh()->status);

        // Chargeback for the BYSTANDER order only; target untouched.
        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.dispute.create',
            'data' => [
                'id' => 900002,
                'refund_amount' => 500000, // kobo
                'currency' => 'NGN',
                'status' => 'awaiting-merchant-feedback',
                'transaction' => [
                    'id' => 777001,
                    'reference' => $bystander['order']->payment_intent_id,
                    'amount' => 500000,
                ],
            ],
        ], ['x-paystack-signature' => 'valid'])->assertOk();

        $this->assertSame('chargeback', $bystander['order']->fresh()->status);
        $this->assertSame('charged_back', $bystander['payment']->fresh()->status->value);
        $this->assertSame('void', $bystander['ticket']->fresh()->status);

        $this->assertSame('refunded', $target['order']->fresh()->status);
        $this->assertSame('refunded', $target['payment']->fresh()->status->value);
    }

    public function test_pending_then_success_webhook_same_transaction_id_still_completes(): void
    {
        Queue::fake();
        $graph = $this->makeOrderGraph(
            ['status' => 'pending'],
            ['status' => 'pending'],
            withTicket: false
        );
        OrderItem::create([
            'order_id' => $graph['order']->id,
            'ticket_tier_id' => $graph['tier']->id,
            'quantity' => 1,
            'unit_price' => 5000.00,
            'inventory_reserved' => true,
            'pricing_window_reserved' => false,
        ]);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->twice()->andReturn(true);
        // Same gateway transaction id on both events: first pending,
        // then success. Dedup must not swallow the success.
        $paystack->shouldReceive('verifyTransaction')->twice()
            ->andReturn(
                ['status' => 'pending', 'id' => 'trx_same', 'reference' => $graph['order']->payment_intent_id],
                [
                    'status' => 'success', 'id' => 'trx_same',
                    'reference' => $graph['order']->payment_intent_id,
                    'amount' => 500000, 'currency' => 'NGN',
                ],
            );
        $this->app->instance(PaystackService::class, $paystack);

        $payload = [
            'event' => 'charge.success',
            'data' => ['id' => 'trx_same', 'reference' => $graph['order']->payment_intent_id],
        ];
        $this->postJson('/api/webhooks/payment-provider', $payload, ['x-paystack-signature' => 'valid'])
            ->assertOk();
        $this->assertSame('pending', $graph['order']->fresh()->status);

        $this->postJson('/api/webhooks/payment-provider', $payload, ['x-paystack-signature' => 'valid'])
            ->assertOk();
        $this->assertSame('completed', $graph['order']->fresh()->status);
        $this->assertSame('success', $graph['payment']->fresh()->status->value);
        $this->assertSame(1, Ticket::where('order_id', $graph['order']->id)->count());
    }

    public function test_approved_refund_crash_retry_reconciles_instead_of_double_refunding(): void
    {
        $graph = $this->makeOrderGraph();
        $refundRequest = RefundRequest::factory()->create([
            'ticket_id' => $graph['ticket']->id,
            'order_id' => $graph['order']->id,
            'event_id' => $graph['order']->event_id,
            'user_id' => $graph['user']->id,
            'payment_id' => $graph['payment']->id,
            'status' => 'approved',
            'refund_amount' => 5000.00,
            'approved_amount' => 5000.00,
            'original_amount' => 5000.00,
        ]);
        $expectedReference = PaymentGatewayService::refundRequestReference((string) $refundRequest->id);
        $paymentId = $graph['payment']->id;

        $paystack = Mockery::mock(PaystackService::class);
        // Exactly ONE gateway refund across all attempts, carrying the
        // deterministic reference, with the intent already persisted.
        $paystack->shouldReceive('refund')->once()
            ->with(Mockery::type('string'), 5000.0, Mockery::type('string'), $expectedReference)
            ->andReturnUsing(function () use ($paymentId, $expectedReference) {
                $this->assertSame(
                    $expectedReference,
                    Payment::find($paymentId)->refund_reference,
                    'intent must be persisted BEFORE the gateway call'
                );
                throw new \RuntimeException('connection reset after gateway accepted refund');
            });
        // Ambiguous-failure reconcile finds nothing yet (list lag);
        // the retry reconcile finds the refund the gateway created.
        $paystack->shouldReceive('findRefundByReference')->twice()
            ->with(Mockery::type('string'), $expectedReference)
            ->andReturn(null, [
                'id' => 987654,
                'reference' => $expectedReference,
                'amount' => 500000, // kobo
                'status' => 'processed',
            ]);

        $service = new PaymentGatewayService($paystack, Mockery::mock(FlutterwaveService::class));

        try {
            $service->processRefund((string) $refundRequest->id);
            $this->fail('first attempt should surface the ambiguous failure');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('connection reset', $e->getMessage());
        }

        // Intent survived the crash; nothing finalized yet.
        $this->assertSame($expectedReference, $graph['payment']->fresh()->refund_reference);
        $this->assertNull($refundRequest->fresh()->payment_gateway_refund_id);
        $this->assertSame(
            $expectedReference,
            $refundRequest->fresh()->payment_gateway_response['refund_intent']['reference'] ?? null
        );

        // Retry adopts the gateway refund; no second refund issued.
        $result = $service->processRefund((string) $refundRequest->id);
        $this->assertSame(987654, $result['id']);
        $this->assertSame('987654', $refundRequest->fresh()->payment_gateway_refund_id);
        $this->assertSame('5000.00', (string) $graph['payment']->fresh()->refunded_amount);
        $this->assertSame('refunded', $graph['payment']->fresh()->status->value);

        // Third call is a stored-result no-op (mock counts prove no
        // further gateway traffic).
        $again = $service->processRefund((string) $refundRequest->id);
        $this->assertSame('5000.00', (string) $graph['payment']->fresh()->refunded_amount);
        $this->assertNotEmpty($again);
    }

    public function test_stale_processing_refund_is_reclaimed_and_intent_preserved_on_failure(): void
    {
        $refund = RefundRequest::factory()->create([
            'status' => 'processing',
            'processing_attempts' => 1,
            'processing_started_at' => now()->subMinutes(30),
            'payment_gateway_response' => ['refund_intent' => ['reference' => 'rfnd-stale', 'state' => 'initiated']],
        ]);

        $gateway = Mockery::mock(PaymentGatewayService::class);
        $gateway->shouldReceive('processRefund')->once()
            ->andThrow(new \RuntimeException('gateway down'));
        $this->app->instance(PaymentGatewayService::class, $gateway);

        try {
            (new ProcessRefundJob((string) $refund->id))->handle();
            $this->fail('job should rethrow while attempts remain');
        } catch (\RuntimeException $e) {
            $this->assertSame('gateway down', $e->getMessage());
        }

        $fresh = $refund->fresh();
        $this->assertSame('failed', $fresh->status->value);
        $this->assertSame(2, $fresh->processing_attempts);
        // Failure bookkeeping must not erase the reconciliation intent.
        $this->assertSame('rfnd-stale', $fresh->payment_gateway_response['refund_intent']['reference'] ?? null);
        $this->assertSame('gateway down', $fresh->payment_gateway_response['error'] ?? null);
    }

    public function test_late_payment_auto_refund_crash_retry_reconciles_instead_of_double_refunding(): void
    {
        $graph = $this->makeOrderGraph(
            ['status' => 'expired'],
            ['status' => 'pending'],
            withTicket: false
        );
        $expectedReference = PaymentGatewayService::latePaymentReference((string) $graph['order']->id);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('refund')->once()
            ->with(Mockery::type('string'), 5000.0, Mockery::type('string'), $expectedReference)
            ->andThrow(new \RuntimeException('timeout after gateway accepted refund'));
        $paystack->shouldReceive('findRefundByReference')->twice()
            ->andReturn(null, [
                'id' => 555001,
                'reference' => $expectedReference,
                'amount' => 500000,
                'status' => 'pending',
            ]);

        $service = new PaymentGatewayService($paystack, Mockery::mock(FlutterwaveService::class));
        $args = [
            $graph['order'], $graph['payment'], 'paystack',
            (string) $graph['order']->gateway_transaction_id, 5000.0,
            'Order expired before payment completed - automatic full refund',
        ];

        try {
            $service->refundLatePayment(...$args);
            $this->fail('first attempt should surface the ambiguous failure');
        } catch (\RuntimeException) {
        }

        // Not falsely refunded: order stays expired, payment pending
        // refund with the intent marker, ready for reconciled retry.
        $this->assertSame('expired', $graph['order']->fresh()->status);
        $this->assertSame('refund_pending', $graph['payment']->fresh()->status->value);
        $this->assertSame($expectedReference, $graph['payment']->fresh()->refund_reference);

        $service->refundLatePayment(...$args);

        $this->assertSame('refunded', $graph['order']->fresh()->status);
        $this->assertSame('refunded', $graph['payment']->fresh()->status->value);
        $this->assertSame('5000.00', (string) $graph['payment']->fresh()->refunded_amount);
    }

    public function test_paystack_webhook_job_late_payment_exhausted_inventory_auto_refunds(): void
    {
        Queue::fake();
        $graph = $this->makeOrderGraph(
            ['status' => 'expired'],
            ['status' => 'pending'],
            withTicket: false
        );
        // Inventory exhausted: the released reservation cannot re-fit.
        $graph['tier']->forceFill(['quantity' => 1, 'sold_count' => 1])->save();
        OrderItem::create([
            'order_id' => $graph['order']->id,
            'ticket_tier_id' => $graph['tier']->id,
            'quantity' => 1,
            'unit_price' => 5000.00,
            'inventory_reserved' => false,
            'pricing_window_reserved' => false,
        ]);
        $expectedReference = PaymentGatewayService::latePaymentReference((string) $graph['order']->id);
        $paymentId = $graph['payment']->id;

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyTransaction')->once()
            ->with($graph['order']->payment_intent_id)
            ->andReturn([
                'status' => 'success',
                'id' => $graph['order']->gateway_transaction_id,
                'reference' => $graph['order']->payment_intent_id,
                'amount' => 500000,
                'currency' => 'NGN',
            ]);
        $paystack->shouldReceive('refund')->once()
            ->with(Mockery::type('string'), 5000.0, Mockery::type('string'), $expectedReference)
            ->andReturnUsing(function () use ($paymentId, $expectedReference) {
                $payment = Payment::find($paymentId);
                $this->assertSame($expectedReference, $payment->refund_reference);
                $this->assertSame('refund_pending', $payment->status->value);

                return ['id' => 777, 'reference' => $expectedReference, 'status' => 'pending'];
            });

        (new ProcessPaystackWebhookJob([
            'event' => 'charge.success',
            'data' => ['id' => 'evt-late-job', 'reference' => $graph['order']->payment_intent_id],
        ]))->handle($paystack);

        $this->assertSame('refunded', $graph['order']->fresh()->status);
        // Never marked success on the way through.
        $this->assertSame('refunded', $graph['payment']->fresh()->status->value);
        $this->assertSame(0, Ticket::where('order_id', $graph['order']->id)->count());
        $this->assertSame(
            'refunded',
            Transaction::where('reference', $graph['order']->payment_intent_id)->first()?->status?->value
        );
    }

    public function test_flutterwave_webhook_job_late_payment_exhausted_inventory_auto_refunds(): void
    {
        Queue::fake();
        $graph = $this->makeOrderGraph(
            ['status' => 'expired', 'payment_gateway' => 'flutterwave'],
            ['status' => 'pending', 'gateway' => 'flutterwave'],
            withTicket: false
        );
        $graph['tier']->forceFill(['quantity' => 1, 'sold_count' => 1])->save();
        OrderItem::create([
            'order_id' => $graph['order']->id,
            'ticket_tier_id' => $graph['tier']->id,
            'quantity' => 1,
            'unit_price' => 5000.00,
            'inventory_reserved' => false,
            'pricing_window_reserved' => false,
        ]);
        $expectedReference = PaymentGatewayService::latePaymentReference((string) $graph['order']->id);

        $flutterwave = Mockery::mock(FlutterwaveService::class);
        $flutterwave->shouldReceive('verifyTransaction')->once()
            ->with('flw-txn-1')
            ->andReturn([
                'status' => 'successful',
                'id' => 'flw-txn-1',
                'tx_ref' => $graph['order']->payment_intent_id,
                'amount' => 5000.00,
                'currency' => 'NGN',
            ]);
        $flutterwave->shouldReceive('refund')->once()
            ->with('flw-txn-1', 5000.0, Mockery::type('string'), $expectedReference)
            ->andReturn(['id' => 888, 'flw_ref' => 'FLW-REF-1', 'status' => 'completed']);

        (new ProcessFlutterwaveWebhookJob([
            'event' => 'charge.completed',
            'data' => ['id' => 'flw-txn-1', 'tx_ref' => $graph['order']->payment_intent_id],
        ]))->handle($flutterwave);

        $this->assertSame('refunded', $graph['order']->fresh()->status);
        $this->assertSame('refunded', $graph['payment']->fresh()->status->value);
        $this->assertSame(0, Ticket::where('order_id', $graph['order']->id)->count());
    }

    public function test_webhook_job_fulfilment_failure_never_marks_payment_success_and_retry_completes(): void
    {
        Queue::fake();
        $graph = $this->makeOrderGraph(
            ['status' => 'pending'],
            ['status' => 'pending'],
            withTicket: false
        );
        OrderItem::create([
            'order_id' => $graph['order']->id,
            'ticket_tier_id' => $graph['tier']->id,
            'quantity' => 1,
            'unit_price' => 5000.00,
            'inventory_reserved' => true,
            'pricing_window_reserved' => false,
        ]);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyTransaction')->twice()
            ->andReturn([
                'status' => 'success',
                'id' => $graph['order']->gateway_transaction_id,
                'reference' => $graph['order']->payment_intent_id,
                'amount' => 500000,
                'currency' => 'NGN',
            ]);

        $fulfilment = Mockery::mock(OrderFulfilmentService::class);
        $fulfilment->shouldReceive('fulfil')->once()
            ->andThrow(new \RuntimeException('ticket issuance exploded'));
        $this->app->instance(OrderFulfilmentService::class, $fulfilment);

        $job = new ProcessPaystackWebhookJob([
            'event' => 'charge.success',
            'data' => ['id' => 'evt-fulfil-fail', 'reference' => $graph['order']->payment_intent_id],
        ]);

        try {
            $job->handle($paystack);
            $this->fail('fulfilment failure must propagate for queue retry');
        } catch (\RuntimeException $e) {
            $this->assertSame('ticket issuance exploded', $e->getMessage());
        }

        // Autocommit completion (pooler 25P02): order is the healable
        // completed marker, but payment/transaction are NEVER marked
        // success before fulfilment succeeded.
        $this->assertSame('completed', $graph['order']->fresh()->status);
        $this->assertSame('pending', $graph['payment']->fresh()->status->value);
        $this->assertNull(Transaction::where('reference', $graph['order']->payment_intent_id)->first());
        $this->assertSame(0, Ticket::where('order_id', $graph['order']->id)->count());

        // Retry with working fulfilment heals and completes exactly once.
        $this->app->forgetInstance(OrderFulfilmentService::class);
        $job->handle($paystack);

        $this->assertSame('completed', $graph['order']->fresh()->status);
        $this->assertSame('success', $graph['payment']->fresh()->status->value);
        $this->assertSame(1, Ticket::where('order_id', $graph['order']->id)->count());
        $this->assertSame(
            'success',
            Transaction::where('reference', $graph['order']->payment_intent_id)->first()?->status?->value
        );
    }

    public function test_paystack_callback_late_payment_exhausted_inventory_auto_refunds(): void
    {
        Queue::fake();
        $graph = $this->makeOrderGraph(
            ['status' => 'expired'],
            ['status' => 'pending'],
            withTicket: false
        );
        $graph['tier']->forceFill(['quantity' => 1, 'sold_count' => 1])->save();
        OrderItem::create([
            'order_id' => $graph['order']->id,
            'ticket_tier_id' => $graph['tier']->id,
            'quantity' => 1,
            'unit_price' => 5000.00,
            'inventory_reserved' => false,
            'pricing_window_reserved' => false,
        ]);
        $expectedReference = PaymentGatewayService::latePaymentReference((string) $graph['order']->id);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyTransaction')->once()
            ->with($graph['order']->payment_intent_id)
            ->andReturn([
                'status' => 'success',
                'id' => $graph['order']->gateway_transaction_id,
                'reference' => $graph['order']->payment_intent_id,
                'amount' => 500000,
                'currency' => 'NGN',
            ]);
        $paystack->shouldReceive('refund')->once()
            ->with(Mockery::type('string'), 5000.0, Mockery::type('string'), $expectedReference)
            ->andReturn(['id' => 999, 'reference' => $expectedReference, 'status' => 'pending']);
        $this->app->instance(PaystackService::class, $paystack);

        $this->get('/api/payments/paystack/callback?reference=' . $graph['order']->payment_intent_id)
            ->assertRedirect();

        $this->assertSame('refunded', $graph['order']->fresh()->status);
        $this->assertSame('refunded', $graph['payment']->fresh()->status->value);
        $this->assertSame(0, Ticket::where('order_id', $graph['order']->id)->count());
    }

    public function test_gateway_refund_payloads_carry_deterministic_reference_and_reconcile_lookup(): void
    {
        Http::fake([
            'https://api.paystack.co/refund*' => Http::sequence()
                ->push(['status' => true, 'data' => ['id' => 42, 'reference' => 'rfnd-abc', 'amount' => 500000, 'status' => 'pending']], 200)
                ->push(['status' => true, 'data' => [['id' => 42, 'reference' => 'rfnd-abc', 'amount' => 500000, 'status' => 'processed']]], 200),
            'https://api.flutterwave.com/v3/transactions/*/refund' => Http::response([
                'status' => 'success',
                'data' => ['id' => 43, 'flw_ref' => 'FLW-1', 'amount_refunded' => 5000, 'status' => 'completed'],
            ], 200),
            'https://api.flutterwave.com/v3/refunds*' => Http::response([
                'status' => 'success',
                'data' => [[
                    'id' => 43, 'flw_ref' => 'FLW-1', 'transaction_id' => 999,
                    'amount_refunded' => 5000, 'status' => 'completed',
                    'comment' => 'rfnd-xyz customer request',
                ]],
            ], 200),
        ]);

        $paystack = new PaystackService('pk', 'sk');
        $paystack->refund('trx_1', 5000.00, 'customer request', 'rfnd-abc');
        $found = $paystack->findRefundByReference('trx_1', 'rfnd-abc');
        $this->assertSame(42, $found['id']);

        $flutterwave = new FlutterwaveService('pk', 'sk', '', 'https://api.flutterwave.com/v3', 'hash');
        $flutterwave->refund('999', 5000.00, 'customer request', 'rfnd-xyz');
        $foundFlw = $flutterwave->findRefundByReference('999', 'rfnd-xyz');
        $this->assertSame('FLW-1', $foundFlw['flw_ref']);

        Http::assertSent(fn ($request) => str_contains($request->url(), 'api.paystack.co/refund')
            && $request->method() === 'POST'
            && ($request['reference'] ?? null) === 'rfnd-abc'
            && ($request['amount'] ?? null) === 500000);
        Http::assertSent(fn ($request) => str_contains($request->url(), '/transactions/999/refund')
            && str_contains((string) ($request['comments'] ?? ''), 'rfnd-xyz'));
    }
}

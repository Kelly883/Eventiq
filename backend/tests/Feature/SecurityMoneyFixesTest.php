<?php

namespace Tests\Feature;

use App\Features\admin\Support\EventCancellationService;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Checkout\Services\TierInventoryReservationService;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Features\Payouts\Models\OrganizerBalance;
use App\Features\Payouts\Models\SettlementConsumption;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Services\SettlementService;
use App\Features\Pricing\Services\EffectivePricingService;
use App\Features\QRCodeTicketing\Services\QRCodeEncryptionService;
use App\Features\QRCodeTicketing\Services\QRCodeService;
use App\Features\Refunds\Jobs\ProcessRefundJob;
use App\Features\Refunds\Models\RefundPolicy;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Carbon\Carbon;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Confirmed security/money fixes:
 *  1 refund request needs no saved method; funding payment resolved
 *  2 stale late-payment flag (webhook + reconcile) derived under lock
 *  3 settlement per-organizer serialization + gateway_refund unique key
 *  4 manual settlement deducts gateway refunds/chargebacks, currency
 *  5 refund job rechecks checked-in (except event_cancelled)
 *  6 cancellation top-up after partial refund
 *  7 offline sync: QR hash only, door window, valid only
 *  8 venue check-in accepts v2 QR payloads
 */
class SecurityMoneyFixesTest extends TestCase
{
    use MockeryPHPUnitIntegration;
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        RateLimiter::for('refund-request', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('refund-status', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('venue-manual-check-in', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
    }

    private function makeUser(bool $admin = false): User
    {
        $user = User::factory()->create(['emailVerified' => true]);
        if ($admin) {
            $role = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
            $user->roles()->syncWithoutDetaching([$role->id]);
        }

        return $user;
    }

    /** Buyer with NO saved payment method; order gateway_transaction_id null (as production). */
    private function makeGraph(array $opts = []): array
    {
        $user = $opts['user'] ?? $this->makeUser();
        $event = Event::factory()->create([
            'status' => 'published', 'is_public' => true, 'currency' => 'NGN',
            'start_datetime' => $opts['start'] ?? now()->addDays(7),
            'end_datetime' => ($opts['start'] ?? now()->addDays(7))->copy()->addHours(4),
            ...(isset($opts['organizer_id']) ? ['organizer_id' => $opts['organizer_id']] : []),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published', 'quantity' => 100,
            'sold_count' => 0, 'price' => $opts['total'] ?? 5000.00, 'currency' => 'NGN',
        ]);
        $order = Order::create([
            'user_id' => $user->id, 'event_id' => $event->id,
            'total_amount' => $opts['total'] ?? 5000.00,
            'subtotal' => $opts['total'] ?? 5000.00,
            'currency' => 'NGN', 'status' => $opts['order_status'] ?? 'completed',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_' . Str::uuid(),
            'gateway_transaction_id' => null,
            'billing_email' => $user->email,
        ]);
        $order->items()->create([
            'ticket_tier_id' => $tier->id, 'quantity' => 1,
            'unit_price' => $opts['total'] ?? 5000.00,
        ]);
        $payment = Payment::create([
            'order_id' => $order->id, 'user_id' => $user->id, 'event_id' => $event->id,
            'payment_intent_id' => $order->payment_intent_id,
            'gateway_transaction_id' => $opts['payment_tx'] ?? ('tx_' . Str::uuid()),
            'amount' => $opts['total'] ?? 5000.00, 'currency' => 'NGN',
            'status' => $opts['payment_status'] ?? 'success', 'gateway' => 'paystack',
            'refunded_amount' => $opts['refunded_amount'] ?? 0,
        ]);
        $ticket = Ticket::factory()->create([
            'user_id' => $user->id, 'event_id' => $event->id,
            'ticket_tier_id' => $tier->id, 'order_id' => $order->id,
            'status' => $opts['ticket_status'] ?? 'valid', 'checked_in' => false,
            'attendee_name' => $user->name, 'attendee_email' => $user->email,
            'qr_code_expires_at' => now()->addDays(7),
        ]);

        return compact('user', 'event', 'tier', 'order', 'payment', 'ticket');
    }

    private function makeRefund(array $graph, array $attrs = []): RefundRequest
    {
        return RefundRequest::factory()->create(array_merge([
            'ticket_id' => $graph['ticket']->id, 'order_id' => $graph['order']->id,
            'event_id' => $graph['event']->id, 'user_id' => $graph['user']->id,
            'payment_id' => $graph['payment']->id, 'status' => 'approved',
            'original_amount' => 5000.00, 'refund_amount' => 5000.00,
            'approved_amount' => 5000.00, 'currency' => 'NGN',
            'reason' => 'personal_circumstances',
        ], $attrs));
    }

    // ---- 1. Refund request: no saved method, funding payment ----

    public function test_refund_request_without_saved_method_resolves_funding_payment(): void
    {
        Queue::fake();
        $graph = $this->makeGraph();
        $this->assertFalse($graph['user']->hasPaymentMethod());
        $this->assertNull($graph['order']->gateway_transaction_id);
        RefundPolicy::create([
            'event_id' => $graph['event']->id, 'organizer_id' => $graph['event']->organizer_id,
            'refund_window_days' => 14, 'refund_percentage_before_event' => 100,
            'allow_refunds_after_event_start' => false, 'processing_time_business_days' => 3,
            'allowed_refund_methods' => ['original_payment_method'],
            'requires_approval' => true,
            'refund_reasons' => ['personal_circumstances'], 'is_active' => true,
        ]);

        $this->actingAs($graph['user'], 'sanctum')->postJson('/api/refunds/request', [
            'ticket_id' => $graph['ticket']->id, 'reason' => 'personal_circumstances',
            'refund_method' => 'original_payment_method',
        ])->assertStatus(201);

        $refund = RefundRequest::where('ticket_id', $graph['ticket']->id)->firstOrFail();
        $this->assertSame((string) $graph['payment']->id, (string) $refund->payment_id);
    }

    public function test_refund_request_without_funding_payment_is_rejected(): void
    {
        Queue::fake();
        $graph = $this->makeGraph(['payment_status' => 'failed', 'payment_tx' => null]);
        RefundPolicy::create([
            'event_id' => $graph['event']->id, 'organizer_id' => $graph['event']->organizer_id,
            'refund_window_days' => 14, 'refund_percentage_before_event' => 100,
            'allow_refunds_after_event_start' => false, 'processing_time_business_days' => 3,
            'allowed_refund_methods' => ['original_payment_method'],
            'requires_approval' => true,
            'refund_reasons' => ['personal_circumstances'], 'is_active' => true,
        ]);

        $this->actingAs($graph['user'], 'sanctum')->postJson('/api/refunds/request', [
            'ticket_id' => $graph['ticket']->id, 'reason' => 'personal_circumstances',
            'refund_method' => 'original_payment_method',
        ])->assertStatus(422);
        $this->assertDatabaseCount('refund_requests', 0);
    }

    // ---- 2. Stale late-payment flag ----

    public function test_webhook_order_expiring_during_verification_is_late_refunded_not_fulfilled(): void
    {
        Queue::fake();
        $graph = $this->makeGraph(['order_status' => 'pending', 'payment_status' => 'pending']);
        $reference = $graph['order']->payment_intent_id;

        $inventory = Mockery::mock(TierInventoryReservationService::class);
        $inventory->shouldReceive('canReReserveOrder')->andReturn(false); // sold out
        $inventory->shouldIgnoreMissing();
        $this->app->instance(TierInventoryReservationService::class, $inventory);
        $pricing = Mockery::mock(EffectivePricingService::class);
        $pricing->shouldReceive('canReReserveOrder')->andReturn(true);
        $pricing->shouldIgnoreMissing();
        $this->app->instance(EffectivePricingService::class, $pricing);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('verifyWebhookSignature')->andReturn(true);
        $paystack->shouldReceive('verifyTransaction')->once()
            ->andReturnUsing(function () use ($graph, $reference) {
                // Order expires while gateway verification is in flight.
                DB::table('orders')->where('id', $graph['order']->id)->update(['status' => 'expired']);

                return ['status' => 'success', 'id' => 'trx_late_1', 'reference' => $reference,
                    'amount' => 500000, 'currency' => 'NGN'];
            });
        $paystack->shouldReceive('refund')->once()
            ->andReturn(['id' => 99001, 'status' => 'processed', 'amount' => 500000]);
        $this->app->instance(PaystackService::class, $paystack);
        $this->app->instance(FlutterwaveService::class, Mockery::mock(FlutterwaveService::class));

        $this->postJson('/api/webhooks/payment-provider', [
            'event' => 'charge.success',
            'data' => ['reference' => $reference, 'id' => 12345],
        ], ['x-paystack-signature' => 'valid'])->assertOk()->assertJson(['refunded' => true]);

        $this->assertSame('refunded', $graph['order']->fresh()->status);
        $this->assertSame(1, Ticket::where('order_id', $graph['order']->id)->count()); // pre-seeded only, none issued
    }

    public function test_reconcile_derives_late_under_lock_not_from_stale_read(): void
    {
        $graph = $this->makeGraph(['order_status' => 'expired', 'payment_status' => 'pending']);
        $reference = $graph['order']->payment_intent_id;
        // Payment reference used by reconcile is payment_intent_id.
        Http::fake(['api.paystack.co/transaction/verify/*' => Http::response([
            'status' => true, 'message' => 'ok',
            'data' => ['id' => 777, 'status' => 'success', 'amount' => 500000,
                'currency' => 'NGN', 'reference' => $reference],
        ])]);

        // Order is revived (back to pending, reservations held again)
        // between the stale read and the locked transaction: the
        // locked derivation must see pending and NOT re-reserve.
        $inventory = Mockery::mock(TierInventoryReservationService::class);
        $inventory->shouldReceive('canReReserveOrder')->once()
            ->andReturnUsing(function () use ($graph) {
                DB::table('orders')->where('id', $graph['order']->id)->update(['status' => 'pending']);

                return true;
            });
        $inventory->shouldReceive('reReserveOrder')->never();
        $this->app->instance(TierInventoryReservationService::class, $inventory);
        $pricing = Mockery::mock(EffectivePricingService::class);
        $pricing->shouldReceive('canReReserveOrder')->andReturn(true);
        $pricing->shouldIgnoreMissing();
        $pricing->shouldReceive('reReserveOrder')->never();
        $this->app->instance(EffectivePricingService::class, $pricing);

        Artisan::call('payments:reconcile');

        $this->assertSame('completed', $graph['order']->fresh()->status);
        $this->assertSame('success', $graph['payment']->fresh()->status->value);
    }

    // ---- 3/4. Settlement serialization, deductions, currency ----

    private function makeSettlementOrganizer(): Organizer
    {
        $user = User::factory()->create();
        $role = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        $user->roles()->attach($role);
        $organizer = Organizer::create([
            'user_id' => $user->id, 'displayName' => $user->name,
            'verificationStatus' => 'verified',
            'paystack_connect_status' => 'enabled', 'paystack_subaccount_code' => 'SUB_test',
            'paystack_recipient_code' => 'RCP_test',
            'flutterwave_connect_status' => 'enabled', 'flutterwave_subaccount_id' => 'FLW_test',
            'currency' => 'NGN',
        ]);
        SettlementPolicy::factory()->create([
            'organizer_id' => $organizer->id, 'platform_commission_percentage' => '10.00',
            'processing_fee_percentage' => '0.00', 'tax_withholding_percentage' => '0.00',
            'minimum_payout_threshold' => '100.00', 'payout_hold_days' => 0,
            'requires_approval' => true, 'auto_approve_threshold' => null,
        ]);

        return $organizer;
    }

    private function settlementOrder(Organizer $organizer, string $amount, string $at, string $status = 'completed', string $currency = 'NGN'): Order
    {
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $order = Order::factory()->create([
            'event_id' => $event->id, 'total_amount' => $amount,
            'currency' => $currency, 'status' => $status,
        ]);
        DB::table('orders')->where('id', $order->id)->update(['created_at' => $at, 'updated_at' => $at]);

        return $order->fresh();
    }

    public function test_settlement_lock_serializes_per_organizer_and_carry_applies_once(): void
    {
        $organizer = $this->makeSettlementOrganizer();
        $this->settlementOrder($organizer, '10000.00', '2026-12-03 10:00:00');
        $this->settlementOrder($organizer, '10000.00', '2026-12-10 10:00:00');
        OrganizerBalance::adjust((int) $organizer->id, 'NGN', '-2000.00');

        // Held lock blocks a second settlement for the same organizer.
        $held = Cache::lock('settlement:organizer:' . $organizer->id, 30);
        $this->assertTrue($held->acquire());
        try {
            SettlementService::withOrganizerLock((int) $organizer->id, fn () => true, waitSeconds: 1);
            $this->fail('expected lock timeout');
        } catch (LockTimeoutException) {
            $this->addToAssertionCount(1);
        } finally {
            $held->release();
        }

        $first = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-12-01')->startOfDay(), Carbon::parse('2026-12-07')->endOfDay());
        $this->assertTrue($first['created']);
        $this->assertSame('7000.00', $first['payout']->payout_amount); // 9000 - 2000 carry
        $this->assertSame('0.00', OrganizerBalance::balanceFor((int) $organizer->id, 'NGN'));

        $second = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-12-08')->startOfDay(), Carbon::parse('2026-12-14')->endOfDay());
        $this->assertTrue($second['created']);
        $this->assertSame('9000.00', $second['payout']->payout_amount); // carry not re-applied
    }

    public function test_gateway_refund_consumption_unique_and_incremental(): void
    {
        $organizer = $this->makeSettlementOrganizer();
        $order = $this->settlementOrder($organizer, '10000.00', '2026-12-03 10:00:00', 'partially_refunded');
        $payment = Payment::factory()->create([
            'order_id' => $order->id, 'amount' => '10000.00', 'currency' => 'NGN',
            'status' => 'partially_refunded', 'refunded_amount' => '4000.00',
            'refunded_at' => '2026-12-05 10:00:00',
        ]);

        $first = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-12-01')->startOfDay(), Carbon::parse('2026-12-07')->endOfDay());
        $this->assertTrue($first['created']);
        $this->assertSame('4000.00', $first['payout']->refunds_deducted);

        $key = SettlementConsumption::where('kind', 'gateway_refund')->value('consumption_key');
        $this->assertSame('gateway_refund:' . $payment->id . ':4000.00', $key);

        // Duplicate active consumption of the same delta is rejected by DB.
        try {
            DB::transaction(fn () => SettlementConsumption::create([
                'payout_id' => $first['payout']->id, 'organizer_id' => $organizer->id,
                'kind' => 'gateway_refund', 'order_id' => $order->id, 'payment_id' => $payment->id,
                'amount' => '4000.00', 'currency' => 'NGN', 'consumption_key' => $key,
            ]));
            $this->fail('expected unique violation');
        } catch (\Illuminate\Database\QueryException) {
            $this->addToAssertionCount(1);
        }

        // A later partial refund consumes only the new delta, new key.
        DB::table('payments')->where('id', $payment->id)
            ->update(['refunded_amount' => '6000.00', 'refunded_at' => '2026-12-10 10:00:00']);
        $second = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-12-08')->startOfDay(), Carbon::parse('2026-12-14')->endOfDay());
        $this->assertTrue($second['created']);
        $this->assertSame('2000.00', $second['payout']->refunds_deducted);
        $this->assertSame(
            ['gateway_refund:' . $payment->id . ':4000.00', 'gateway_refund:' . $payment->id . ':6000.00'],
            SettlementConsumption::where('kind', 'gateway_refund')->orderBy('created_at')->pluck('consumption_key')->all()
        );
    }

    public function test_manual_settlement_deducts_chargeback_and_rejects_currency_mismatch(): void
    {
        $admin = $this->makeUser(admin: true);
        $organizer = $this->makeSettlementOrganizer();
        $this->settlementOrder($organizer, '10000.00', '2026-12-03 10:00:00');
        $charged = $this->settlementOrder($organizer, '10000.00', '2026-12-03 11:00:00', 'chargeback');
        Payment::factory()->create([
            'order_id' => $charged->id, 'amount' => '10000.00', 'currency' => 'NGN',
            'status' => 'charged_back', 'refunded_amount' => '10000.00',
            'refunded_at' => '2026-12-05 10:00:00',
        ]);

        $payload = [
            'organizer_id' => $organizer->id,
            'settlement_period_start_date' => '2026-12-01',
            'settlement_period_end_date' => '2026-12-07',
            'gross_revenue' => 20000,
        ];
        // Ignoring the chargeback is rejected with the required total.
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/settlements', $payload)
            ->assertStatus(422)->assertJsonValidationErrors('refunds_deducted');

        $created = $this->actingAs($admin, 'sanctum')->postJson('/api/admin/settlements',
            $payload + ['refunds_deducted' => 10000])->assertCreated();
        $this->assertEquals(10000, $created->json('data.refundsDeducted'));
        $this->assertDatabaseHas('settlement_consumptions', [
            'payout_id' => $created->json('data.id'), 'kind' => 'chargeback',
        ]);

        // Currency mismatch: USD orders cannot settle as NGN.
        $organizer2 = $this->makeSettlementOrganizer();
        $this->settlementOrder($organizer2, '10000.00', '2026-12-03 10:00:00', 'completed', 'USD');
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/settlements', [
            'organizer_id' => $organizer2->id,
            'settlement_period_start_date' => '2026-12-01',
            'settlement_period_end_date' => '2026-12-07',
            'gross_revenue' => 10000, 'currency' => 'NGN',
        ])->assertStatus(422)->assertJsonValidationErrors('currency');
    }

    // ---- 5. Refund job checked-in recheck ----

    public function test_refund_job_rejects_checked_in_ticket_except_event_cancelled(): void
    {
        $graph = $this->makeGraph();
        $graph['ticket']->forceFill([
            'status' => 'checked_in', 'checked_in' => true, 'checked_in_at' => now(),
        ])->save();
        $refund = $this->makeRefund($graph);

        $gateway = Mockery::mock(PaymentGatewayService::class);
        $gateway->shouldReceive('processRefund')->never();
        $this->app->instance(PaymentGatewayService::class, $gateway);

        (new ProcessRefundJob((string) $refund->id))->handle();
        $this->assertSame('rejected', $refund->fresh()->status->value);

        // Event-cancelled refunds still pay a checked-in attendee.
        $graph2 = $this->makeGraph();
        $graph2['ticket']->forceFill([
            'status' => 'checked_in', 'checked_in' => true, 'checked_in_at' => now(),
        ])->save();
        $refund2 = $this->makeRefund($graph2, ['reason' => 'event_cancelled']);
        $gateway2 = Mockery::mock(PaymentGatewayService::class);
        $gateway2->shouldReceive('processRefund')->once()->andReturn(['id' => 555]);
        $this->app->instance(PaymentGatewayService::class, $gateway2);

        (new ProcessRefundJob((string) $refund2->id))->handle();
        $this->assertSame('completed', $refund2->fresh()->status->value);
    }

    // ---- 6. Cancellation top-up ----

    public function test_cancellation_tops_up_completed_partial_refund(): void
    {
        Queue::fake();
        $admin = $this->makeUser(admin: true);
        $graph = $this->makeGraph();
        $this->makeRefund($graph, [
            'status' => 'completed', 'refund_amount' => 2000.00,
            'approved_amount' => 2000.00, 'completed_at' => now(),
        ]);
        $graph['payment']->forceFill(['status' => 'partially_refunded', 'refunded_amount' => 2000.00])->save();
        $graph['order']->forceFill(['status' => 'partially_refunded'])->save();

        $result = app(EventCancellationService::class)->cancel($graph['event'], 'Venue closed', $admin, approvalExecuted: true);

        $this->assertSame(1, $result['refunds_queued']);
        $topUp = RefundRequest::where('ticket_id', $graph['ticket']->id)
            ->where('reason', 'event_cancelled')->firstOrFail();
        $this->assertSame('3000.00', (string) $topUp->refund_amount);
        $this->assertSame('approved', $topUp->status->value);
        Queue::assertPushed(ProcessRefundJob::class);
    }

    public function test_cancellation_tops_up_gateway_only_partial_and_void_ticket(): void
    {
        Queue::fake();
        $admin = $this->makeUser(admin: true);

        // Gateway-only partial (no refund request).
        $graph = $this->makeGraph([
            'order_status' => 'partially_refunded', 'payment_status' => 'partially_refunded',
            'refunded_amount' => 2000.00,
        ]);
        app(EventCancellationService::class)->cancel($graph['event'], 'Venue closed', $admin, approvalExecuted: true);
        $topUp = RefundRequest::where('ticket_id', $graph['ticket']->id)->firstOrFail();
        $this->assertSame('3000.00', (string) $topUp->refund_amount);

        // Ticket already voided by a completed partial refund.
        $graph2 = $this->makeGraph(['ticket_status' => 'void']);
        $this->makeRefund($graph2, [
            'status' => 'completed', 'refund_amount' => 2000.00,
            'approved_amount' => 2000.00, 'completed_at' => now(),
        ]);
        $graph2['payment']->forceFill(['status' => 'partially_refunded', 'refunded_amount' => 2000.00])->save();
        $graph2['order']->forceFill(['status' => 'partially_refunded'])->save();
        app(EventCancellationService::class)->cancel($graph2['event'], 'Venue closed', $admin, approvalExecuted: true);
        $topUp2 = RefundRequest::where('ticket_id', $graph2['ticket']->id)
            ->where('reason', 'event_cancelled')->firstOrFail();
        $this->assertSame('3000.00', (string) $topUp2->refund_amount);
    }

    public function test_cancellation_pending_partial_is_bumped_and_approved_partial_defers_topup(): void
    {
        Queue::fake();
        $admin = $this->makeUser(admin: true);

        $graph = $this->makeGraph();
        $pending = $this->makeRefund($graph, [
            'status' => 'pending', 'refund_amount' => 2000.00, 'approved_amount' => null,
        ]);
        app(EventCancellationService::class)->cancel($graph['event'], 'Venue closed', $admin, approvalExecuted: true);
        $pending->refresh();
        $this->assertSame('5000.00', (string) $pending->refund_amount);
        $this->assertSame('approved', $pending->status->value);
        $this->assertSame('event_cancelled', $pending->reason->value);
        $this->assertSame(1, RefundRequest::where('ticket_id', $graph['ticket']->id)->count());

        // Approved partial: marker recorded, top-up queued on completion.
        $graph2 = $this->makeGraph();
        $approved = $this->makeRefund($graph2, [
            'status' => 'approved', 'refund_amount' => 2000.00, 'approved_amount' => 2000.00,
        ]);
        app(EventCancellationService::class)->cancel($graph2['event'], 'Venue closed', $admin, approvalExecuted: true);
        $this->assertStringContainsString('event_cancelled_topup_due=3000.00', (string) $approved->fresh()->admin_notes);
        $this->assertSame(1, RefundRequest::where('ticket_id', $graph2['ticket']->id)->count());

        $gateway = Mockery::mock(PaymentGatewayService::class);
        $gateway->shouldReceive('processRefund')->once()->andReturn(['id' => 556]);
        $this->app->instance(PaymentGatewayService::class, $gateway);
        (new ProcessRefundJob((string) $approved->id))->handle();

        $topUp = RefundRequest::where('ticket_id', $graph2['ticket']->id)
            ->where('reason', 'event_cancelled')->firstOrFail();
        $this->assertSame('3000.00', (string) $topUp->refund_amount);
        $this->assertSame('approved', $topUp->status->value);
    }

    // ---- 7. Offline sync hash / door window / valid only ----

    public function test_offline_sync_hash_only_door_window_valid_only(): void
    {
        $organizerUser = $this->makeUser();
        $role = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer']);
        $organizerUser->roles()->attach($role);
        $organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);

        $near = $this->makeGraph(['user' => $organizerUser, 'organizer_id' => $organizer->id, 'start' => now()->addHours(12)]);
        $sentinel = 'v2:RAW-QR-SENTINEL-' . Str::random(16);
        $near['ticket']->forceFill(['qr_code_data' => $sentinel])->save();
        $checkedIn = Ticket::factory()->create([
            'event_id' => $near['event']->id, 'ticket_tier_id' => $near['tier']->id,
            'order_id' => $near['order']->id, 'status' => 'checked_in', 'checked_in' => true,
            'checked_in_at' => now(), 'attendee_email' => 'a@example.com',
        ]);
        $far = $this->makeGraph(['user' => $organizerUser, 'organizer_id' => $organizer->id, 'start' => now()->addDays(7)]);

        $token = strtolower(bin2hex(random_bytes(32)));
        $registered = $this->actingAs($organizerUser, 'sanctum')->postJson('/api/notifications/device-tokens', [
            'token' => $token, 'provider' => 'offline', 'device_type' => 'web', 'offline_enabled' => true,
        ])->assertCreated();
        $secret = $registered->json('data.deviceSecret');

        $response = $this->actingAs($organizerUser, 'sanctum')
            ->getJson('/api/offline-sync/tickets', [
                'X-Device-Token' => $token, 'X-Device-Secret' => $secret,
            ])->assertOk();

        $tickets = collect($response->json('data.tickets'));
        $this->assertSame([$near['ticket']->id], $tickets->pluck('id')->all());
        $row = $tickets->first();
        $this->assertNull($row['qrCodeData']);
        $this->assertNull($row['ticket_code']);
        $this->assertSame(hash('sha256', $sentinel), $row['qrCodeHash']);
        $this->assertStringNotContainsString($sentinel, $response->getContent());
        $this->assertContains($checkedIn->id, $response->json('data.deletedTicketIds'));
        $this->assertNotContains($far['ticket']->id, $tickets->pluck('id')->all());
    }

    // ---- 8. Venue check-in v2 QR ----

    public function test_venue_check_in_accepts_v2_qr_and_rejects_forged(): void
    {
        $admin = $this->makeUser(admin: true);
        $graph = $this->makeGraph(['start' => now()->addHours(2)]);
        $meta = app(QRCodeService::class)->generateForTicketWithMeta($graph['ticket']);
        $graph['ticket']->forceFill([
            'qr_code_data' => $meta['encrypted_payload'], 'qr_nonce' => $meta['nonce'],
        ])->save();
        $this->assertStringStartsWith('v2:', $meta['encrypted_payload']);

        $this->actingAs($admin, 'sanctum')->postJson('/api/venue/check-in', [
            'ticket_code' => $meta['encrypted_payload'],
            'event_id' => $graph['event']->id,
            'scanned_at' => now()->toIso8601String(),
            'client_mutation_id' => (string) Str::uuid(),
        ])->assertOk()->assertJsonPath('success', true);
        $this->assertSame('checked_in', $graph['ticket']->fresh()->status);

        // Forged v2 payload (valid encryption, bad signature) rejected.
        $graph2 = $this->makeGraph(['start' => now()->addHours(2)]);
        $forged = QRCodeEncryptionService::encrypt([
            'ticket_id' => $graph2['ticket']->id, 'event_id' => $graph2['event']->id,
            'nonce' => 'forged', 'signature' => str_repeat('0', 64),
        ]);
        $this->actingAs($admin, 'sanctum')->postJson('/api/venue/check-in', [
            'ticket_code' => $forged, 'event_id' => $graph2['event']->id,
            'scanned_at' => now()->toIso8601String(),
            'client_mutation_id' => (string) Str::uuid(),
        ])->assertStatus(422);
        $this->assertSame('valid', $graph2['ticket']->fresh()->status);
    }
}

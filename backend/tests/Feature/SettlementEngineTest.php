<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Services\SettlementService;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class SettlementEngineTest extends TestCase
{
    use RefreshDatabase;

    private Organizer $organizer;
    private Event $event;
    private Carbon $start;
    private Carbon $end;

    protected function setUp(): void
    {
        parent::setUp();
        $user = User::factory()->create();
        $this->organizer = Organizer::create([
            'user_id' => $user->id,
            'displayName' => 'Org',
            'currency' => 'NGN',
            // Settlement generation is tier-gated: unverified/fraud-held
            // organizers are skipped (OrganizerOnboardingTest). This
            // suite covers engine math for a payout-eligible organizer.
            'verificationStatus' => 'verified',
        ]);
        $this->event = Event::factory()->create(['organizer_id' => $this->organizer->id]);
        $this->start = Carbon::parse('2026-12-01')->startOfDay();
        $this->end = Carbon::parse('2026-12-07')->endOfDay();
    }

    private function policy(array $overrides = []): SettlementPolicy
    {
        return SettlementPolicy::factory()->create(array_merge([
            'organizer_id' => $this->organizer->id,
            'platform_commission_percentage' => '10.00',
            'processing_fee_percentage' => '2.50',
            'tax_withholding_percentage' => '5.00',
            'minimum_payout_threshold' => '1000.00',
            'payout_hold_days' => 0,
            'requires_approval' => true,
            'auto_approve_threshold' => null,
        ], $overrides));
    }

    private function order(string $amount, string $at = '2026-12-03 10:00:00', string $status = 'completed'): Order
    {
        $order = Order::factory()->create([
            'event_id' => $this->event->id,
            'total_amount' => $amount,
            'currency' => 'NGN',
            'status' => $status,
        ]);
        DB::table('orders')->where('id', $order->id)
            ->update(['created_at' => $at, 'updated_at' => $at]);
        return $order->fresh();
    }

    private function refund(Order $order, string $amount, string $completedAt = '2026-12-05 10:00:00'): RefundRequest
    {
        $refund = RefundRequest::factory()->create([
            'event_id' => $this->event->id,
            'order_id' => $order->id,
            'status' => 'completed',
            'refund_amount' => $amount,
            'approved_amount' => $amount,
            'currency' => 'NGN',
        ]);
        DB::table('refund_requests')->where('id', $refund->id)
            ->update(['completed_at' => $completedAt]);
        return $refund->fresh();
    }

    public function test_engine_math_to_the_kobo_with_refunds(): void
    {
        $this->policy();
        $o1 = $this->order('100000.00');
        $this->order('50000.00', '2026-12-04 10:00:00');
        $this->order('99999.00', '2026-12-04 11:00:00', 'pending'); // excluded
        $this->refund($o1, '10000.00');

        $result = app(SettlementService::class)
            ->generateForOrganizer($this->organizer, $this->start, $this->end);

        $this->assertTrue($result['created']);
        $payout = $result['payout'];
        // gross 150000, refunds 10000, net 140000
        // commission 10% net = 14000, processing 2.5% gross = 3750,
        // tax 5% net = 7000, payout = 140000-14000-3750-7000 = 115250
        $this->assertSame('150000.00', $payout->gross_revenue);
        $this->assertSame('10000.00', $payout->refunds_deducted);
        $this->assertSame('140000.00', $payout->net_revenue);
        $this->assertSame('14000.00', $payout->platform_commission_amount);
        $this->assertSame('3750.00', $payout->processing_fee_amount);
        $this->assertSame('7000.00', $payout->tax_withholding_amount);
        $this->assertSame('115250.00', $payout->payout_amount);
        $this->assertSame(PayoutStatus::Calculated, $payout->status);

        $calculation = $payout->calculation;
        $this->assertNotNull($calculation);
        $this->assertSame(2, $calculation->total_order_count);
        $this->assertSame(1, $calculation->total_refunds_processed);
        $this->assertCount(3, $calculation->items);
        $this->assertSame('115250.00', $calculation->calculation_details['payout_amount']);
    }

    public function test_engine_idempotent_rerun_and_no_double_settle_next_period(): void
    {
        $this->policy();
        $this->order('100000.00');
        $service = app(SettlementService::class);

        $first = $service->generateForOrganizer($this->organizer, $this->start, $this->end);
        $second = $service->generateForOrganizer($this->organizer, $this->start, $this->end);
        $this->assertTrue($first['created']);
        $this->assertFalse($second['created']);
        $this->assertSame('already_exists', $second['skipped_reason']);
        $this->assertSame($first['payout']->id, $second['payout']->id);
        $this->assertSame(1, Payout::count());

        // Next period: the settled order is excluded, nothing new.
        $next = $service->generateForOrganizer(
            $this->organizer,
            Carbon::parse('2026-12-08')->startOfDay(),
            Carbon::parse('2026-12-14')->endOfDay(),
        );
        $this->assertFalse($next['created']);
        $this->assertSame('no_earnings', $next['skipped_reason']);
    }

    public function test_below_minimum_skips_and_rolls_forward(): void
    {
        $this->policy(['minimum_payout_threshold' => '50000.00']);
        $this->order('10000.00');
        $service = app(SettlementService::class);

        $first = $service->generateForOrganizer($this->organizer, $this->start, $this->end);
        $this->assertFalse($first['created']);
        $this->assertSame('below_minimum', $first['skipped_reason']);
        $this->assertSame(0, Payout::count());

        // More sales next period: carried-forward order settles too.
        $this->order('100000.00', '2026-12-10 10:00:00');
        $next = $service->generateForOrganizer(
            $this->organizer,
            Carbon::parse('2026-12-08')->startOfDay(),
            Carbon::parse('2026-12-14')->endOfDay(),
        );
        $this->assertTrue($next['created']);
        $this->assertSame('110000.00', $next['payout']->gross_revenue);
    }

    public function test_auto_approve_and_hold_period(): void
    {
        $this->policy([
            'requires_approval' => true,
            'auto_approve_threshold' => '200000.00',
            'payout_hold_days' => 365,
        ]);
        $this->order('100000.00');
        $service = app(SettlementService::class);

        $held = $service->generateForOrganizer($this->organizer, $this->start, $this->end);
        $this->assertSame('hold_period', $held['skipped_reason']);

        $forced = $service->generateForOrganizer($this->organizer, $this->start, $this->end, force: true);
        $this->assertTrue($forced['created']);
        $this->assertSame(PayoutStatus::Approved, $forced['payout']->status);
    }

    public function test_no_policy_and_tier_policy_resolution(): void
    {
        $this->order('100000.00');
        $service = app(SettlementService::class);

        $none = $service->generateForOrganizer($this->organizer, $this->start, $this->end);
        $this->assertSame('no_policy', $none['skipped_reason']);

        SettlementPolicy::factory()->create(['organizer_id' => null, 'organizer_tier' => 'standard']);
        $tier = $service->generateForOrganizer($this->organizer, $this->start, $this->end);
        $this->assertTrue($tier['created']);
    }

    public function test_artisan_command_generates_settlements(): void
    {
        $this->policy();
        $this->order('100000.00');

        $this->artisan('payouts:generate-settlements', [
            '--period' => '2026-12-01:2026-12-07',
            '--organizer' => $this->organizer->id,
        ])->assertExitCode(0);

        $this->assertSame(1, Payout::count());
    }

    public function test_soft_deleted_completed_orders_are_excluded(): void
    {
        $this->policy();
        $live = $this->order('100000.00');
        $deleted = $this->order('50000.00', '2026-12-04 10:00:00');
        DB::table('orders')->where('id', $deleted->id)
            ->update(['deleted_at' => '2026-12-05 10:00:00']);

        $result = app(SettlementService::class)
            ->generateForOrganizer($this->organizer, $this->start, $this->end);

        $this->assertTrue($result['created']);
        $this->assertSame('100000.00', $result['payout']->gross_revenue);
        $this->assertSame(1, $result['payout']->calculation->total_order_count);
        $this->assertSame([$live->id], $result['payout']->calculation->order_ids);
    }
}

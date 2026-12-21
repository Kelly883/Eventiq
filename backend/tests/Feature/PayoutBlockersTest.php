<?php

namespace Tests\Feature;

use App\Features\Payment\Models\OrganizerPayout;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Payouts\Models\PayoutCalculationItem;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Services\PayoutTransferService;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Mockery;
use Tests\TestCase;

class PayoutBlockersTest extends TestCase
{
    use RefreshDatabase;

    private function makeOrganizer(): Organizer
    {
        $user = User::factory()->create();
        return Organizer::create([
            'user_id' => $user->id,
            'displayName' => $user->name,
            'verificationStatus' => 'verified',
            'paystack_connect_status' => 'enabled',
            'paystack_subaccount_code' => 'SUB_test',
            'paystack_recipient_code' => 'RCP_test',
            'currency' => 'NGN',
        ]);
    }

    private function makeAdmin(): User
    {
        $role = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        $admin = User::factory()->create(['role_id' => $role->id]);
        $admin->roles()->attach($role);
        return $admin;
    }

    private function bearer(User $user): array
    {
        return ['Authorization' => 'Bearer ' . $user->createToken('t')->plainTextToken];
    }

    private function fakeGateway(string $status = 'success', ?\Throwable $throw = null): void
    {
        $mock = Mockery::mock(PaymentGatewayService::class);
        if ($throw) {
            $mock->shouldReceive('initiatePayout')->andThrow($throw);
        } else {
            $mock->shouldReceive('initiatePayout')->andReturn([
                'id' => 'trf_123', 'reference' => 'ref_123', 'status' => $status,
            ]);
        }
        $mock->shouldReceive('checkTransferStatus')->andReturn(['status' => $status]);
        $this->app->instance(PaymentGatewayService::class, $mock);
    }

    private function approvedPayout(Organizer $organizer, bool $withMethod = true): Payout
    {
        if ($withMethod) {
            OrganizerPayoutMethod::create([
                'organizer_id' => $organizer->id,
                'bank_code' => '058',
                'bank_name' => 'GTBank',
                'account_number' => '0123456789',
                'account_name' => 'Organizer',
                'is_default' => true,
            ]);
        }
        $payout = Payout::factory()->approved()->create(['organizer_id' => $organizer->id]);
        PayoutCalculation::factory()->create([
            'payout_id' => $payout->id,
            'organizer_id' => $organizer->id,
            'calculation_details' => ['payout_amount' => (string) $payout->payout_amount],
        ]);
        return $payout->fresh();
    }

    public function test_all_four_models_create_find_and_relationships(): void
    {
        $organizer = $this->makeOrganizer();
        $admin = $this->makeAdmin();
        $policy = SettlementPolicy::factory()->create(['organizer_id' => $organizer->id]);
        $this->assertNotNull(SettlementPolicy::find($policy->id));

        $payout = Payout::factory()->create([
            'organizer_id' => $organizer->id,
            'settlement_policy_id' => $policy->id,
        ]);
        $payout->forceFill(['approved_by' => $admin->id, 'initiated_by' => $admin->id])->save();

        $calculation = PayoutCalculation::factory()->create([
            'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
        ]);
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $item = PayoutCalculationItem::factory()->create([
            'payout_calculation_id' => $calculation->id, 'event_id' => $event->id,
        ]);

        $payout->refresh();
        $this->assertSame($organizer->id, $payout->organizer->id);
        $this->assertSame($admin->id, $payout->approver->id);
        $this->assertSame($admin->id, $payout->approvedBy->id);
        $this->assertSame($admin->id, $payout->initiator->id);
        $this->assertSame($policy->id, $payout->settlementPolicy->id);
        $this->assertSame($calculation->id, $payout->calculation->id);
        $this->assertCount(1, $payout->calculations);
        $this->assertSame($item->id, $calculation->items->first()->id);
        $this->assertSame($event->id, $item->event->id);
        $this->assertSame($payout->id, $policy->payouts->first()->id);
        $this->assertSame($payout->id, $organizer->settlementPayouts->first()->id);
        $this->assertNotNull(PayoutCalculationItem::find($item->id));
    }

    public function test_scopes_including_date_range_end_day(): void
    {
        $organizer = $this->makeOrganizer();
        $inside = Payout::factory()->pending()->create([
            'organizer_id' => $organizer->id,
            'settlement_period_start_date' => Carbon::parse('2026-12-08 12:00:00'),
            'settlement_period_end_date' => Carbon::parse('2026-12-14 23:59:59'),
        ]);
        Payout::factory()->approved()->create(['organizer_id' => $organizer->id]);

        $this->assertCount(2, Payout::byOrganizer($organizer->id)->get());
        $this->assertSame($inside->id, Payout::byStatus('pending')->first()->id);
        $this->assertContains($inside->id, Payout::byDateRange('2026-12-01', '2026-12-08')->pluck('id')->all());
        $this->assertCount(1, Payout::awaitingProcessing()->get());
    }

    public function test_casts_enum_and_mass_assignment_guard(): void
    {
        $payout = Payout::factory()->create();
        $this->assertSame('10000.00', $payout->gross_revenue);
        $this->assertInstanceOf(Carbon::class, $payout->settlement_period_start_date);
        $this->assertSame(PayoutStatus::Pending, $payout->status);
        $this->assertSame('₦8,750.00', $payout->calculateNetAmount());

        $this->expectException(\ValueError::class);
        $payout->forceFill(['status' => 'bogus_status'])->save();
    }

    public function test_status_and_amounts_not_mass_assignable(): void
    {
        $organizer = $this->makeOrganizer();
        $payout = Payout::create([
            'organizer_id' => $organizer->id,
            'settlement_period_start_date' => now()->subWeek(),
            'settlement_period_end_date' => now(),
            'status' => 'completed',
            'payout_amount' => '999999.00',
            'approved_by' => (string) \Illuminate\Support\Str::uuid(),
            'retry_count' => 99,
        ]);
        $this->assertSame(PayoutStatus::Pending, $payout->fresh()->status);
        $this->assertSame('0.00', $payout->fresh()->payout_amount);
        $this->assertNull($payout->fresh()->approved_by);
        $this->assertSame(0, $payout->fresh()->retry_count);
    }

    public function test_negative_amount_rejected_not_clamped(): void
    {
        $payout = Payout::factory()->make();
        $this->expectException(\InvalidArgumentException::class);
        $payout->forceFill(['payout_amount' => '-5.00'])->save();
    }

    public function test_can_auto_approve_and_can_retry_edges(): void
    {
        $policy = SettlementPolicy::factory()->make([
            'requires_approval' => true, 'auto_approve_threshold' => '1000.00', 'is_active' => true,
        ]);
        $this->assertTrue($policy->canAutoApprove('1000.00'));
        $this->assertFalse($policy->canAutoApprove('1000.01'));
        $this->assertFalse($policy->canAutoApprove('0'));
        $this->assertFalse($policy->canAutoApprove('-5'));

        $policy->auto_approve_threshold = null;
        $this->assertFalse($policy->canAutoApprove('1.00'));

        $policy->requires_approval = false;
        $this->assertTrue($policy->canAutoApprove('999999.00'));

        $policy->is_active = false;
        $this->assertFalse($policy->canAutoApprove('1.00'));

        $this->assertSame('333.33', SettlementPolicy::factory()->make([
            'platform_commission_percentage' => '10.00',
        ])->calculatePlatformFee('3333.33'));

        $payout = Payout::factory()->failed()->create([
            'retry_count' => 2, 'next_retry_at' => now()->subMinute(),
            'policy_snapshot' => ['max_retries' => 5],
        ]);
        $this->assertTrue($payout->canRetry());
        $payout->forceFill(['retry_count' => 5])->save();
        $this->assertFalse($payout->fresh()->canRetry());
    }

    public function test_calculation_and_item_immutability(): void
    {
        $calculation = PayoutCalculation::factory()->create();
        $item = PayoutCalculationItem::factory()->create([
            'payout_calculation_id' => $calculation->id,
        ]);

        foreach ([
            fn () => $calculation->update(['total_order_count' => 9]),
            fn () => $calculation->delete(),
            fn () => DB::table('payout_calculations')->where('id', $calculation->id)->update(['total_order_count' => 9]),
            fn () => DB::table('payout_calculations')->where('id', $calculation->id)->delete(),
            fn () => $item->update(['net_amount' => '1.00']),
            fn () => $item->delete(),
            fn () => DB::table('payout_calculation_items')->where('id', $item->id)->update(['net_amount' => '1.00']),
            fn () => DB::table('payout_calculation_items')->where('id', $item->id)->delete(),
        ] as $attempt) {
            try {
                // Savepoint: on Postgres a rejected statement aborts
                // the surrounding transaction (25P02) unless it runs
                // in a nested transaction that rolls back to here.
                DB::transaction(fn () => $attempt());
                $this->fail('Immutability was not enforced');
            } catch (\Throwable) {
                $this->addToAssertionCount(1);
            }
        }
        $this->assertDatabaseHas('payout_calculations', ['id' => $calculation->id]);
        $this->assertDatabaseHas('payout_calculation_items', ['id' => $item->id]);
    }

    public function test_correction_supersedes_calculation(): void
    {
        $payout = Payout::factory()->create();
        $original = PayoutCalculation::factory()->create(['payout_id' => $payout->id]);
        $correction = PayoutCalculation::factory()->create([
            'payout_id' => $payout->id,
            'supersedes_id' => $original->id,
            'is_current' => false,
        ]);
        $this->assertSame($correction->id, $payout->fresh()->calculation->id);
        $this->assertCount(2, $payout->fresh()->calculations);
    }

    public function test_double_payout_same_period_blocked_but_cancelled_allowed(): void
    {
        $organizer = $this->makeOrganizer();
        $attrs = [
            'organizer_id' => $organizer->id,
            'settlement_period_start_date' => Carbon::parse('2026-12-01')->startOfDay(),
            'settlement_period_end_date' => Carbon::parse('2026-12-07')->endOfDay(),
        ];
        $first = Payout::factory()->create($attrs);
        try {
            DB::transaction(fn () => Payout::factory()->create($attrs));
            $this->fail('Duplicate organizer+period was allowed');
        } catch (\Illuminate\Database\QueryException) {
            $this->addToAssertionCount(1);
        }
        $first->markAsCancelled();
        $replacement = Payout::factory()->create($attrs);
        $this->assertNotSame($first->id, $replacement->id);
    }

    public function test_transition_guards(): void
    {
        $payout = Payout::factory()->completed()->create();
        $this->expectException(\RuntimeException::class);
        $payout->markAsApproved();
    }

    public function test_admin_endpoints_index_show_summary_approve_export(): void
    {
        $admin = $this->makeAdmin();
        $organizer = $this->makeOrganizer();
        $payout = Payout::factory()->calculated()->create(['organizer_id' => $organizer->id]);
        PayoutCalculation::factory()->create(['payout_id' => $payout->id]);

        $this->getJson('/api/admin/settlements', $this->bearer($admin))->assertOk();
        $this->getJson("/api/admin/settlements/{$payout->id}", $this->bearer($admin))->assertOk();
        $summary = $this->getJson('/api/admin/settlements/summary', $this->bearer($admin))->assertOk();
        $summary->assertJsonPath('payout_counts.calculated', 1);
        $this->getJson('/api/admin/settlements/export', $this->bearer($admin))->assertOk();

        $this->postJson("/api/admin/settlements/{$payout->id}/approve", [], $this->bearer($admin))
            ->assertOk()->assertJsonPath('data.status', 'approved');
        // Second approve is an illegal transition.
        $this->postJson("/api/admin/settlements/{$payout->id}/approve", [], $this->bearer($admin))
            ->assertStatus(422);
    }

    public function test_admin_policy_store_validates_real_fields(): void
    {
        $admin = $this->makeAdmin();
        $organizer = $this->makeOrganizer();
        $response = $this->postJson('/api/admin/settlement-policies', [
            'organizer_id' => $organizer->id,
            'platform_commission_percentage' => 12.5,
            'processing_fee_percentage' => 1.5,
            'minimum_payout_threshold' => 5000,
            'payout_frequency' => 'weekly',
            'allowed_payout_methods' => ['paystack'],
        ], $this->bearer($admin));
        $response->assertStatus(201)
            ->assertJsonPath('data.platformCommissionPercentage', 12.5)
            ->assertJsonPath('data.organizerId', $organizer->id);
    }

    public function test_admin_process_transfers_and_completes(): void
    {
        $this->fakeGateway('success');
        $admin = $this->makeAdmin();
        $organizer = $this->makeOrganizer();
        $payout = $this->approvedPayout($organizer);

        $this->postJson("/api/admin/settlements/{$payout->id}/process", [], $this->bearer($admin))
            ->assertOk()->assertJsonPath('data.status', 'completed');

        $payout->refresh();
        $this->assertSame('trf_123', $payout->payment_gateway_payout_id);
        $this->assertNotNull($payout->transfer);
        $this->assertSame($payout->id, $payout->transfer->settlement_id);
        $this->assertDatabaseCount('organizer_payouts', 1);
    }

    public function test_double_process_rejected(): void
    {
        $this->fakeGateway('success');
        $organizer = $this->makeOrganizer();
        $payout = $this->approvedPayout($organizer);
        $service = app(PayoutTransferService::class);

        $service->process($payout);
        $this->expectException(\RuntimeException::class);
        $service->process($payout->fresh());
    }

    public function test_gateway_failure_marks_failed_and_retry_reattempts(): void
    {
        $organizer = $this->makeOrganizer();
        $payout = $this->approvedPayout($organizer);

        $this->fakeGateway(throw: new \RuntimeException('gateway down'));
        try {
            app(PayoutTransferService::class)->process($payout);
            $this->fail('Expected gateway exception');
        } catch (\RuntimeException $e) {
            $this->assertSame('gateway down', $e->getMessage());
        }
        $payout->refresh();
        $this->assertSame(PayoutStatus::Failed, $payout->status);
        $this->assertSame(1, $payout->retry_count);
        $this->assertNotNull($payout->next_retry_at);
        $this->assertSame(1, OrganizerPayout::count());

        // Backoff elapsed, gateway healthy: same transfer record reused.
        $payout->forceFill(['next_retry_at' => now()->subMinute()])->save();
        $this->fakeGateway('success');
        $result = app(PayoutTransferService::class)->process($payout->fresh());
        $this->assertSame(PayoutStatus::Completed, $result->status);
        $this->assertSame(1, OrganizerPayout::count());
        $this->assertSame(2, OrganizerPayout::first()->attempt_count);
    }

    public function test_process_without_payout_method_rejected_before_claim(): void
    {
        $organizer = $this->makeOrganizer();
        $payout = $this->approvedPayout($organizer, withMethod: false);
        try {
            app(PayoutTransferService::class)->process($payout);
            $this->fail('Expected missing-method rejection');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('no payout method', $e->getMessage());
        }
        $this->assertSame(PayoutStatus::Approved, $payout->fresh()->status);
    }

    public function test_process_amount_above_calculated_net_rejected(): void
    {
        $organizer = $this->makeOrganizer();
        $payout = $this->approvedPayout($organizer);
        $payout->forceFill(['payout_amount' => '999999.00'])->save();
        $this->expectException(\RuntimeException::class);
        app(PayoutTransferService::class)->process($payout->fresh());
    }

    public function test_gateway_pending_stays_processing_then_reconciles(): void
    {
        $organizer = $this->makeOrganizer();
        $payout = $this->approvedPayout($organizer);
        $this->fakeGateway('pending');

        $result = app(PayoutTransferService::class)->process($payout);
        $this->assertSame(PayoutStatus::Processing, $result->status);
        $this->assertSame('trf_123', $result->payment_gateway_payout_id);

        $this->fakeGateway('success');
        $result = app(PayoutTransferService::class)->reconcile($result);
        $this->assertSame(PayoutStatus::Completed, $result->status);
    }
}

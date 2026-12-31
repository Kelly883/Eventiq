<?php

namespace Tests\Feature;

use App\Features\admin\Support\AdminApprovalService;
use App\Features\Checkout\Models\Payment;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\OrganizerBalance;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Refunds\Jobs\ProcessRefundJob;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\AdminApprovalRequest;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Admin dashboard audit slice B (backend money APIs): the remaining
 * DB::transaction + lockForUpdate shapes on admin money paths
 * (refund approve/reject, maker-checker approvals, settlement
 * creation/cancel, carry balance, cancellation top-up) abort
 * SQLSTATE 25P02 on the Neon pooler and are converted to autocommit
 * conditional claims; fraud self-clearing is barred; admin payments
 * Buyer/Method/Net are populated/fall back honestly.
 */
class AdminMoneyAuditSliceBTest extends TestCase
{
    use RefreshDatabase;

    private function makeAdmin(array $attrs = []): User
    {
        $admin = User::factory()->create(array_merge(['emailVerified' => true], $attrs));
        $role = Role::firstOrCreate(
            ['name' => 'admin'],
            ['description' => 'Administrator', 'isSystemRole' => true]
        );
        $admin->roles()->syncWithoutDetaching([$role->id]);

        return $admin;
    }

    public function test_converted_money_paths_have_no_transaction_or_row_lock(): void
    {
        foreach ([
            'Features/Refunds/Services/RefundService.php',
            'Features/Refunds/Jobs/ProcessRefundJob.php',
            'Features/admin/Support/AdminApprovalService.php',
            'Features/Payouts/Models/Payout.php',
            'Features/Payouts/Models/OrganizerBalance.php',
            'Features/Payouts/Services/SettlementService.php',
            'Features/Payouts/Controllers/AdminSettlementController.php',
        ] as $path) {
            $source = file_get_contents(app_path($path));
            $this->assertStringNotContainsString('DB::transaction(', $source, $path);
            $this->assertStringNotContainsString('->lockForUpdate()', $source, $path);
        }
    }

    public function test_admin_refund_approve_claims_once_and_reject_after_is_422(): void
    {
        Queue::fake();
        $admin = $this->makeAdmin();
        $refund = RefundRequest::factory()->create(['status' => 'pending']);

        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$refund->id}/approve", [])
            ->assertOk();
        $this->assertSame('approved', $refund->fresh()->status->value);
        Queue::assertPushed(ProcessRefundJob::class, 1);

        // Second decision loses the claim, whichever verb.
        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$refund->id}/approve", [])
            ->assertStatus(422);
        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$refund->id}/reject", ['admin_notes' => 'no'])
            ->assertStatus(422);
        Queue::assertPushed(ProcessRefundJob::class, 1);
    }

    public function test_admin_cannot_approve_own_refund(): void
    {
        Queue::fake();
        $admin = $this->makeAdmin();
        $refund = RefundRequest::factory()->create([
            'status' => 'pending', 'user_id' => $admin->id,
        ]);

        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$refund->id}/approve", [])
            ->assertStatus(403);
        $this->assertSame('pending', $refund->fresh()->status->value);
        Queue::assertNothingPushed();
    }

    public function test_admin_cannot_clear_own_fraud_alert_but_can_reject_it(): void
    {
        $admin = $this->makeAdmin();
        $alert = FraudEvent::factory()->create([
            'user_id' => $admin->id, 'user_email' => $admin->email,
            'status' => 'auto_blocked', 'risk_score' => 85, 'risk_level' => 'high',
            'amount' => 15000, 'currency' => 'NGN',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'ref_' . Str::uuid(),
        ]);

        foreach (['approve', 'dismiss'] as $action) {
            $this->actingAs($admin, 'sanctum')
                ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review", ['action' => $action])
                ->assertStatus(403);
            $this->assertSame('auto_blocked', $alert->fresh()->status);
        }

        // Sustaining the hold is allowed; clearing needs a second admin.
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review", ['action' => 'reject'])
            ->assertOk();
        $this->assertSame('rejected', $alert->fresh()->status);
    }

    public function test_approval_execute_failure_compensates_back_to_pending(): void
    {
        $maker = $this->makeAdmin();
        $checker = $this->makeAdmin();
        $svc = app(AdminApprovalService::class);
        $approval = $svc->request(
            AdminApprovalRequest::TYPE_SETTING_CHANGE, $maker, 'setting', (string) Str::uuid(),
            ['key' => 'missing.setting.key', 'value' => 1, 'old_value' => null], 'r'
        );

        try {
            $svc->approve($approval, $checker);
            $this->fail('missing setting approval executed');
        } catch (\RuntimeException $e) {
            $this->assertSame(404, $e->getCode());
        }
        // Claim compensated: reviewable again, not stranded approved.
        $fresh = $approval->fresh();
        $this->assertSame(AdminApprovalRequest::STATUS_PENDING, $fresh->status);
        $this->assertNull($fresh->approved_by);
    }

    public function test_carry_balance_expecting_claim_and_atomic_adjust(): void
    {
        $organizer = Organizer::factory()->create();

        $this->assertSame('0.00', OrganizerBalance::balanceFor($organizer->id, 'NGN'));
        OrganizerBalance::adjust($organizer->id, 'NGN', '-500.00');
        OrganizerBalance::adjust($organizer->id, 'NGN', '200.00');
        $this->assertSame('-300.00', OrganizerBalance::balanceFor($organizer->id, 'NGN'));

        // Stale expectation loses; exact expectation claims.
        try {
            OrganizerBalance::adjustExpecting($organizer->id, 'NGN', '300.00', '0.00');
            $this->fail('stale carry expectation applied');
        } catch (\DomainException) {
        }
        $this->assertSame('-300.00', OrganizerBalance::balanceFor($organizer->id, 'NGN'));
        $this->assertSame('0.00', OrganizerBalance::adjustExpecting($organizer->id, 'NGN', '300.00', '-300.00'));
    }

    public function test_payout_cancel_reverses_balance_exactly_once_including_repair(): void
    {
        $organizer = Organizer::factory()->create();
        OrganizerBalance::adjust($organizer->id, 'NGN', '1000.00');
        $payout = Payout::factory()->calculated()->create([
            'organizer_id' => $organizer->id, 'currency' => 'NGN',
        ]);
        // Delta was applied at creation (balance 0 -> 1000).
        \Illuminate\Support\Facades\DB::table('payouts')->where('id', $payout->id)
            ->update(['balance_applied_at' => now()]);
        PayoutCalculation::factory()->create([
            'payout_id' => $payout->id,
            'organizer_id' => $organizer->id,
            'calculation_details' => ['balance_delta' => '1000.00'],
        ]);

        $payout->fresh()->markAsCancelled('rejected by admin');
        $this->assertSame(PayoutStatus::Cancelled, $payout->fresh()->status);
        $this->assertSame('0.00', OrganizerBalance::balanceFor($organizer->id, 'NGN'));

        // Repair re-entry on the cancelled payout must not reverse again.
        $payout->fresh()->markAsCancelled('rejected by admin');
        $this->assertSame('0.00', OrganizerBalance::balanceFor($organizer->id, 'NGN'));
    }

    public function test_admin_payments_buyer_method_net_fallbacks(): void
    {
        $admin = $this->makeAdmin();
        $buyer = User::factory()->create(['email' => 'buyer@example.com']);
        Payment::factory()->create([
            'user_id' => $buyer->id,
            'amount' => '5000.00', 'fees' => '75.00', 'net_amount' => null,
            'currency' => 'NGN', 'status' => 'success', 'gateway' => 'paystack',
            'customer_email' => null, 'payment_method' => null, 'payment_channel' => null,
        ]);

        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/payments')
            ->assertOk()
            ->assertJsonPath('data.0.buyerEmail', 'buyer@example.com')
            ->assertJsonPath('data.0.paymentMethod', 'paystack')
            ->assertJsonPath('data.0.netAmount', '4925.00');

        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/payments/reconciliation')
            ->assertOk()
            ->assertJsonPath('report.byStatus.success.net', '4925.00')
            ->assertJsonPath('report.byMethod.0.paymentMethod', 'paystack');
    }

    public function test_admin_payments_net_stays_null_when_fees_unknown(): void
    {
        $admin = $this->makeAdmin();
        Payment::factory()->create([
            'amount' => '5000.00', 'fees' => null, 'net_amount' => null,
            'currency' => 'NGN', 'status' => 'success', 'gateway' => 'paystack',
        ]);

        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/payments')
            ->assertOk()
            ->assertJsonPath('data.0.netAmount', null);
    }
}

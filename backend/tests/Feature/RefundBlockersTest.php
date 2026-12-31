<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payment\Models\PaymentMethod;
use App\Features\Refunds\Enums\RefundStatusEnum;
use App\Features\Refunds\Jobs\ProcessRefundJob;
use App\Features\Refunds\Models\RefundAppeal;
use App\Features\Refunds\Models\RefundPolicy;
use App\Features\Refunds\Models\RefundRequest;
use App\Features\Refunds\Services\RefundService;
use App\Models\Event;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Tests\TestCase;

/**
 * Regression tests for the 2026-12-16 refund blocker fixes:
 * UUID models, relations, admin approve/reject as UUID user, partial
 * amounts, status endpoint, real appeals, re-request after rejection,
 * organizer second-event policy, transition guards, job claim/retry,
 * guest flow, policy enforcement, idempotency replay.
 */
class RefundBlockersTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        RateLimiter::for('refund-request', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('refund-status', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
    }

    private function makeUser(bool $admin = false): User
    {
        $user = User::factory()->create(['emailVerified' => true]);
        $user->paymentMethods()->create([
            'gateway' => 'paystack',
            'gateway_payment_method_id' => 'pm_' . strtolower($user->id),
            'type' => 'card',
            'is_default' => true,
            'last_four' => '4242',
            'brand' => 'visa',
        ]);
        if ($admin) {
            $role = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
            $user->roles()->syncWithoutDetaching([$role->id]);
        }

        return $user;
    }

    private function makeTicket(User $user, array $opts = []): Ticket
    {
        $organizer = $user->organizer()->firstOrCreate([], ['displayName' => $user->name]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => $opts['event_start'] ?? now()->addDays(7),
            'end_datetime' => now()->addDays(8),
            'currency' => 'NGN',
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id,
            'status' => 'published',
            'quantity' => 100,
            'sold_count' => 0,
            'price' => $opts['price'] ?? 5000.00,
        ]);
        $order = Order::create([
            'user_id' => $opts['guest'] ?? false ? null : $user->id,
            'event_id' => $event->id,
            'total_amount' => $opts['total'] ?? 5000.00,
            'subtotal' => $opts['subtotal'] ?? 5000.00,
            'currency' => 'NGN',
            'status' => 'completed',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_' . \Illuminate\Support\Str::uuid(),
            'gateway_transaction_id' => 'tx_' . \Illuminate\Support\Str::uuid(),
            'billing_email' => $opts['guest_email'] ?? $user->email,
        ]);
        if (isset($opts['order_created_at'])) {
            $order->forceFill(['created_at' => $opts['order_created_at']])->save();
        }
        Payment::create([
            'order_id' => $order->id,
            'payment_intent_id' => $order->payment_intent_id,
            'gateway_transaction_id' => $order->gateway_transaction_id,
            'amount' => $opts['total'] ?? 5000.00,
            'currency' => 'NGN',
            'status' => 'success',
            'gateway' => 'paystack',
        ]);

        return Ticket::factory()->create([
            'user_id' => $opts['guest'] ?? false ? null : $user->id,
            'event_id' => $event->id,
            'ticket_tier_id' => $tier->id,
            'order_id' => $order->id,
            'status' => 'valid',
            'attendee_name' => $user->name,
            'attendee_email' => $opts['guest_email'] ?? $user->email,
        ]);
    }

    private function makePolicy(Ticket $ticket, User $user, array $attrs = []): RefundPolicy
    {
        return RefundPolicy::create(array_merge([
            'event_id' => $ticket->event_id,
            'organizer_id' => $ticket->event->organizer_id,
            'refund_window_days' => 14,
            'refund_percentage_before_event' => 100,
            'refund_percentage_after_event_start' => 50,
            'allow_refunds_after_event_start' => false,
            'processing_time_business_days' => 3,
            'allowed_refund_methods' => ['original_payment_method', 'store_credit'],
            'requires_approval' => true,
            'refund_reasons' => ['event_cancelled', 'personal_circumstances', 'duplicate_purchase', 'other', 'payment_issue', 'policy_violation'],
            'is_active' => true,
        ], $attrs));
    }

    private function requestRefund(User $user, Ticket $ticket, array $extra = [])
    {
        return $this->actingAs($user, 'sanctum')->postJson('/api/refunds/request', array_merge([
            'ticket_id' => $ticket->id,
            'reason' => 'event_cancelled',
            'refund_method' => 'original_payment_method',
        ], $extra));
    }

    // ------------------------------------------------------------------

    public function test_all_three_models_create_and_find_with_uuid(): void
    {
        $policy = RefundPolicy::factory()->create();
        $this->assertNotNull(RefundPolicy::find($policy->id));

        $refund = RefundRequest::factory()->create();
        $this->assertNotNull(RefundRequest::find($refund->id));
        $this->assertSame(RefundStatusEnum::PENDING, $refund->fresh()->status);

        $appeal = RefundAppeal::factory()->create();
        $found = RefundAppeal::find($appeal->id);
        $this->assertNotNull($found);
        $this->assertSame($appeal->id, $found->id);
        $this->assertNotNull($found->refundRequest);
        $this->assertNotNull($found->user);
    }

    public function test_relations_including_policy_link_and_inverses(): void
    {
        $user = $this->makeUser();
        $ticket = $this->makeTicket($user);
        $policy = $this->makePolicy($ticket, $user);

        $this->requestRefund($user, $ticket)->assertStatus(201);

        $refund = RefundRequest::firstOrFail();
        $this->assertSame($policy->id, $refund->refund_policy_id);
        $this->assertSame($policy->id, $refund->refundPolicy->id);
        $this->assertSame(1, $policy->refundRequests()->count());
        $this->assertNotNull($refund->policy_snapshot);
        $this->assertSame($policy->id, $refund->policy_snapshot['refund_policy_id']);
        $this->assertNotNull($refund->payment);
        $this->assertSame('NGN', $refund->currency);
        $this->assertStringStartsWith('₦', $refund->formatted_amount);

        // Inverse relations
        $this->assertSame(1, $user->refundRequests()->count());
        $this->assertSame(1, $ticket->refundRequests()->count());
        $this->assertSame(1, $ticket->order->refundRequests()->count());
        $this->assertSame(1, $ticket->event->refundRequests()->count());
        $this->assertSame($policy->id, $ticket->event->activeRefundPolicy->id);
        $this->assertSame(1, $ticket->event->organizer->refundPolicies()->count());
    }

    public function test_status_endpoint_works_for_owner(): void
    {
        $user = $this->makeUser();
        $ticket = $this->makeTicket($user);
        $id = $this->requestRefund($user, $ticket)->assertStatus(201)->json('data.refundRequestId');

        $this->actingAs($user, 'sanctum')
            ->getJson("/api/refunds/status/{$id}")
            ->assertOk()
            ->assertJsonPath('data.refundRequestId', $id)
            ->assertJsonPath('data.status', 'pending')
            ->assertJsonPath('data.currency', 'NGN')
            ->assertJsonPath('data.refundAmount', '5000.00');
    }

    public function test_admin_approve_as_uuid_user_persists_partial_amount(): void
    {
        Queue::fake();
        $admin = $this->makeUser(admin: true);
        $user = $this->makeUser();
        $ticket = $this->makeTicket($user);
        $id = $this->requestRefund($user, $ticket)->json('data.refundRequestId');

        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$id}/approve", [
                'approved_amount' => 2500,
                'admin_notes' => 'Partial refund',
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'approved')
            ->assertJsonPath('data.approvedAmount', '2500.00')
            ->assertJsonPath('data.adminNotes', 'Partial refund');

        $refund = RefundRequest::findOrFail($id);
        $this->assertSame($admin->id, $refund->approved_by);
        $this->assertSame($admin->id, $refund->reviewed_by);
        $this->assertNotNull($refund->reviewed_at);
        $this->assertSame($admin->id, $refund->approver->id);
        Queue::assertPushed(ProcessRefundJob::class);
    }

    public function test_approve_over_amount_rejected(): void
    {
        $admin = $this->makeUser(admin: true);
        $user = $this->makeUser();
        $ticket = $this->makeTicket($user);
        $id = $this->requestRefund($user, $ticket)->json('data.refundRequestId');

        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$id}/approve", ['approved_amount' => 99999])
            ->assertStatus(422);

        $this->expectException(\RuntimeException::class);
        app(RefundService::class)->approve($id, $admin->id, 99999.0);
    }

    public function test_transition_guards(): void
    {
        Queue::fake();
        $admin = $this->makeUser(admin: true);
        $service = app(RefundService::class);

        $completed = RefundRequest::factory()->create(['status' => 'completed']);
        try {
            $service->reject($completed->id, $admin->id, 'nope');
            $this->fail('Rejecting a completed refund should throw');
        } catch (\RuntimeException $e) {
            $this->assertSame(422, $e->getCode());
        }
        try {
            $service->approve($completed->id, $admin->id);
            $this->fail('Approving a completed refund should throw');
        } catch (\RuntimeException $e) {
            $this->assertSame(422, $e->getCode());
        }

        $rejected = RefundRequest::factory()->rejected()->create();
        try {
            $service->approve($rejected->id, $admin->id);
            $this->fail('Approving a rejected refund should throw');
        } catch (\RuntimeException $e) {
            $this->assertSame(422, $e->getCode());
        }
    }

    public function test_appeal_creates_row_and_enforces_limit_and_deadline(): void
    {
        Queue::fake();
        $admin = $this->makeUser(admin: true);
        $user = $this->makeUser();
        $ticket = $this->makeTicket($user);
        $id = $this->requestRefund($user, $ticket)->json('data.refundRequestId');

        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$id}/reject", ['admin_notes' => 'Not eligible'])
            ->assertOk()->assertJsonPath('data.status', 'rejected');

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/refunds/{$id}/appeal", ['reason' => 'Please reconsider'])
            ->assertOk()->assertJsonPath('data.status', 'pending')
            ->assertJsonPath('data.appealCount', 1);

        $this->assertDatabaseCount('refund_appeals', 1);
        $appeal = RefundAppeal::firstOrFail();
        $this->assertSame('Please reconsider', $appeal->appeal_reason);
        $this->assertSame('pending', $appeal->status->value);

        // Admin rejects again -> appeal row resolved, second appeal allowed.
        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$id}/reject", ['admin_notes' => 'Still no'])
            ->assertOk();
        $this->assertSame('rejected', $appeal->fresh()->status->value);

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/refunds/{$id}/appeal", ['reason' => 'Second appeal'])
            ->assertOk();
        $this->assertDatabaseCount('refund_appeals', 2);

        // Deadline: rejection reviewed 30 days ago -> appeal refused.
        $old = RefundRequest::factory()->rejected()->create([
            'user_id' => $user->id,
            'reviewed_at' => now()->subDays(30),
        ]);
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/refunds/{$old->id}/appeal", ['reason' => 'Too late'])
            ->assertStatus(422);

        // Limit: appeal_count at max -> refused.
        $maxed = RefundRequest::factory()->rejected()->create([
            'user_id' => $user->id,
            'appeal_count' => 3,
            'reviewed_at' => now(),
        ]);
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/refunds/{$maxed->id}/appeal", ['reason' => 'Fourth'])
            ->assertStatus(422);
    }

    public function test_re_request_after_rejection_and_duplicate_active_blocked(): void
    {
        Queue::fake();
        $admin = $this->makeUser(admin: true);
        $user = $this->makeUser();
        $ticket = $this->makeTicket($user);

        $id = $this->requestRefund($user, $ticket)->assertStatus(201)->json('data.refundRequestId');
        // Duplicate while active -> 409, not 500.
        $this->requestRefund($user, $ticket)->assertStatus(409);

        $this->actingAs($admin, 'sanctum')
            ->putJson("/api/admin/refunds/{$id}/reject", ['admin_notes' => 'No'])
            ->assertOk();

        // Re-request after rejection works (blanket unique dropped).
        $this->requestRefund($user, $ticket)->assertStatus(201);
        $this->assertDatabaseCount('refund_requests', 2);
    }

    public function test_organizer_second_event_policy_and_one_active_per_event(): void
    {
        $user = $this->makeUser();
        $ticket1 = $this->makeTicket($user);
        $ticket2 = $this->makeTicket($user); // same organizer, second event
        $this->assertSame($ticket1->event->organizer_id, $ticket2->event->organizer_id);
        $this->assertNotSame($ticket1->event_id, $ticket2->event_id);

        $this->makePolicy($ticket1, $user);
        $this->makePolicy($ticket2, $user); // previously UNIQUE(organizer_id) blocked this
        $this->assertDatabaseCount('refund_policies', 2);

        // Second ACTIVE policy for the same event violates the partial unique.
        $this->expectException(\Illuminate\Database\QueryException::class);
        $this->makePolicy($ticket1, $user);
    }

    public function test_guest_refund_flow(): void
    {
        $caller = $this->makeUser();
        $ticket = $this->makeTicket($caller, ['guest' => true, 'guest_email' => 'guest@example.com']);

        // Email alone is no longer a credential -> 403.
        $this->requestRefund($caller, $ticket, ['guest_email' => 'guest@example.com'])
            ->assertStatus(403);

        // Signed expiring token (emailed to attendee) -> created, user_id null.
        $svc = app(\App\Features\Refunds\Services\GuestRefundTokenService::class);
        $token = $svc->issue($ticket->id, 'guest@example.com');
        $response = $this->requestRefund($caller, $ticket, ['guest_token' => $token])
            ->assertStatus(201)
            ->assertJsonPath('data.userId', null)
            ->assertJsonPath('data.guestEmail', 'guest@example.com');

        // Token is single-use for request creation.
        $this->requestRefund($caller, $ticket, ['guest_token' => $token])->assertStatus(403);

        $id = $response->json('data.refundRequestId');
        $statusToken = $svc->issue($ticket->id, 'guest@example.com');
        $this->actingAs($caller, 'sanctum')
            ->getJson("/api/refunds/status/{$id}", ['X-Guest-Refund-Token' => $statusToken])
            ->assertOk();
    }

    public function test_policy_enforcement_window_reason_method_max_per_user(): void
    {
        $user = $this->makeUser();

        // Window: purchased 30 days ago, window 14 days.
        $ticket = $this->makeTicket($user, ['order_created_at' => now()->subDays(30)]);
        $this->makePolicy($ticket, $user, ['refund_window_days' => 14]);
        $this->requestRefund($user, $ticket)->assertStatus(403);

        // Reason not allowed by policy.
        $ticket2 = $this->makeTicket($user);
        $this->makePolicy($ticket2, $user, ['refund_reasons' => ['event_cancelled']]);
        $this->requestRefund($user, $ticket2, ['reason' => 'other'])->assertStatus(422);

        // Method not allowed by policy.
        $ticket3 = $this->makeTicket($user);
        $this->makePolicy($ticket3, $user, ['allowed_refund_methods' => ['store_credit']]);
        $this->requestRefund($user, $ticket3)->assertStatus(422);

        // Max refunds per user.
        $ticket4 = $this->makeTicket($user);
        $ticket5 = $this->makeTicket($user);
        // Same event for both tickets: point ticket5 at ticket4's event.
        $ticket5->forceFill(['event_id' => $ticket4->event_id])->save();
        $this->makePolicy($ticket4, $user, ['max_refunds_per_user' => 1]);
        $this->requestRefund($user, $ticket4)->assertStatus(201);
        $this->requestRefund($user, $ticket5)->assertStatus(403);
    }

    public function test_idempotency_replay_via_body_key(): void
    {
        $user = $this->makeUser();
        $ticket = $this->makeTicket($user);

        $first = $this->requestRefund($user, $ticket, ['idempotency_key' => 'body-key-1'])
            ->assertStatus(201);
        $second = $this->requestRefund($user, $ticket, ['idempotency_key' => 'body-key-1'])
            ->assertStatus(201);

        $this->assertSame(
            $first->json('data.refundRequestId'),
            $second->json('data.refundRequestId')
        );
        $this->assertDatabaseCount('refund_requests', 1);
    }

    public function test_job_claims_atomically_and_retry_from_failed(): void
    {
        $refund = RefundRequest::factory()->create(['status' => 'approved']);

        $gateway = \Mockery::mock(PaymentGatewayService::class);
        $gateway->shouldReceive('processRefund')->once()
            ->andReturn(['id' => 'rf_test_1', 'status' => 'processed']);
        $this->app->instance(PaymentGatewayService::class, $gateway);

        (new ProcessRefundJob($refund->id))->handle();
        $this->assertSame('completed', $refund->fresh()->status->value);
        $this->assertSame(1, $refund->fresh()->processing_attempts);

        // Second run: not claimable, gateway not called again (mock ->once).
        (new ProcessRefundJob($refund->id))->handle();
        $this->assertSame('completed', $refund->fresh()->status->value);

        // Retry from failed works.
        $failed = RefundRequest::factory()->create([
            'status' => 'failed',
            'processing_attempts' => 1,
        ]);
        $gateway2 = \Mockery::mock(PaymentGatewayService::class);
        $gateway2->shouldReceive('processRefund')->once()
            ->andReturn(['id' => 'rf_test_2']);
        $this->app->instance(PaymentGatewayService::class, $gateway2);

        (new ProcessRefundJob($failed->id))->handle();
        $this->assertSame('completed', $failed->fresh()->status->value);
        $this->assertSame(2, $failed->fresh()->processing_attempts);

        // Attempt cap: failed at max attempts is not claimed.
        $capped = RefundRequest::factory()->create([
            'status' => 'failed',
            'processing_attempts' => 3,
        ]);
        (new ProcessRefundJob($capped->id))->handle();
        $this->assertSame('failed', $capped->fresh()->status->value);
    }

    public function test_job_failure_marks_failed_and_rethrows_for_retry(): void
    {
        $refund = RefundRequest::factory()->create(['status' => 'approved']);
        $gateway = \Mockery::mock(PaymentGatewayService::class);
        $gateway->shouldReceive('processRefund')->once()
            ->andThrow(new \RuntimeException('gateway down'));
        $this->app->instance(PaymentGatewayService::class, $gateway);

        try {
            (new ProcessRefundJob($refund->id))->handle();
            $this->fail('Job should rethrow while attempts remain');
        } catch (\RuntimeException $e) {
            $this->assertSame('gateway down', $e->getMessage());
        }
        $this->assertSame('failed', $refund->fresh()->status->value);
    }

    public function test_original_amount_uses_paid_amount_with_discount(): void
    {
        $user = $this->makeUser();
        // Tier 5000, order subtotal 5000, total 4000 after discount.
        $ticket = $this->makeTicket($user, ['total' => 4000.00, 'subtotal' => 5000.00]);
        \App\Features\Checkout\Models\OrderItem::create([
            'order_id' => $ticket->order_id,
            'ticket_tier_id' => $ticket->ticket_tier_id,
            'quantity' => 1,
            'unit_price' => 5000.00,
        ]);

        $this->requestRefund($user, $ticket)->assertStatus(201)
            ->assertJsonPath('data.originalAmount', '4000.00')
            ->assertJsonPath('data.refundAmount', '4000.00');
    }

    public function test_soft_delete_preserves_refund_history(): void
    {
        $refund = RefundRequest::factory()->create();
        $refund->delete();
        $this->assertSoftDeleted('refund_requests', ['id' => $refund->id]);
        $this->assertNotNull(RefundRequest::withTrashed()->find($refund->id));
    }
}

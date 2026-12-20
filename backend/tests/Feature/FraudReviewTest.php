<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Fraud\Models\FraudEvent;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Mockery;
use Tests\TestCase;

/**
 * Canonical fraud contract: admin alerts list/detail/stats/review,
 * checkout + detect persistence, search/pagination, auth and 404s.
 */
class FraudReviewTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['discovery', 'delivery-resend', 'delivery-status'] as $limiter) {
            RateLimiter::for($limiter, fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        }
    }

    private function makeUser(string $role = 'attendee', int $accountAgeDays = 30, array $attrs = []): User
    {
        $user = User::factory()->create(array_merge([
            'emailVerified' => true,
            'created_at' => now()->subDays($accountAgeDays),
        ], $attrs));

        if ($role === 'admin') {
            $adminRole = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
            $user->roles()->attach($adminRole);
        }

        return $user;
    }

    private function makeAlert(User $user, array $attrs = []): FraudEvent
    {
        return FraudEvent::factory()->create(array_merge([
            'user_id' => $user->id,
            'status' => 'pending',
            'risk_score' => 55,
            'risk_level' => 'medium',
            'fraud_factors' => [['code' => 'velocity_exceeded', 'label' => 'Velocity exceeded', 'points' => 35]],
            'amount' => 15000,
            'currency' => 'NGN',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'ref_' . Str::uuid(),
        ], $attrs));
    }

    private function seedTier(User $organizer, float $price = 15000.00): TicketTier
    {
        $event = Event::factory()->create([
            'organizer_id' => $organizer->organizer()->create(['displayName' => $organizer->name])->id,
            'status' => 'published',
        ]);

        return TicketTier::factory()->create([
            'event_id' => $event->id,
            'status' => 'published',
            'quantity' => 100,
            'sold_count' => 0,
            'price' => $price,
        ]);
    }

    private function mockPaystack(): void
    {
        $paystack = Mockery::mock(\App\Features\Payment\Services\PaystackService::class);
        $paystack->shouldReceive('initializeTransaction')->andReturn([
            'authorization_url' => 'https://paystack.com/pay/test',
            'access_code' => 'test-access-code',
            'reference' => 'test-reference',
        ]);
        $this->app->instance(\App\Features\Payment\Services\PaystackService::class, $paystack);
    }

    // ------------------------------------------------------------------
    // GET /api/admin/fraud/alerts (+ detail, stats)
    // ------------------------------------------------------------------

    public function test_alerts_list_shape_meta_and_legacy_status_mapping(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $legacy = $this->makeAlert($user, ['status' => 'flagged', 'risk_score' => 92, 'risk_level' => 'high']);
        $this->makeAlert($user, ['status' => 'approved', 'risk_score' => 5, 'risk_level' => 'low']);

        $response = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts');

        $response->assertOk()
            ->assertJsonStructure([
                'data' => ['*' => [
                    'id', 'status', 'risk_level', 'risk_score', 'factors',
                    'user' => ['id', 'name', 'email'],
                    'order' => ['id', 'total', 'currency', 'status', 'reference'],
                    'amount', 'currency', 'gateway', 'transaction_reference',
                    'event_type', 'created_at', 'reviewed_by', 'reviewed_at', 'review_note',
                ]],
                'meta' => ['current_page', 'last_page', 'per_page', 'total'],
            ])
            ->assertJsonPath('meta.total', 2);

        $byId = collect($response->json('data'))->keyBy('id');
        // Legacy 'flagged' reads as canonical 'pending'; score 92 is critical
        // even though the stored level said 'high'.
        $this->assertSame('pending', $byId[$legacy->id]['status']);
        $this->assertSame('critical', $byId[$legacy->id]['risk_level']);
        $this->assertSame(92, $byId[$legacy->id]['risk_score']);
        $this->assertSame(
            [['code' => 'velocity_exceeded', 'label' => 'Velocity exceeded', 'points' => 35]],
            $byId[$legacy->id]['factors']
        );
    }

    public function test_alerts_search_filters_and_pagination(): void
    {
        $admin = $this->makeUser('admin');
        $alice = $this->makeUser('attendee', 30, ['name' => 'Alice Searchable', 'email' => 'alice@example.com']);
        $bob = $this->makeUser('attendee', 30, ['name' => 'Bob Other', 'email' => 'bob@example.com']);
        $a1 = $this->makeAlert($alice, ['payment_intent_id' => 'ref_findme_123']);
        $this->makeAlert($alice, ['status' => 'auto_blocked', 'risk_score' => 80]);
        $this->makeAlert($bob, ['status' => 'pending', 'risk_score' => 45]);

        // Search by email, by reference, by order id.
        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts?search=alice@example.com')
            ->assertOk()->assertJsonPath('meta.total', 2);
        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts?search=ref_findme_123')
            ->assertOk()->assertJsonPath('meta.total', 1)
            ->assertJsonPath('data.0.id', $a1->id);
        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts?search=' . $a1->order_id)
            ->assertOk()->assertJsonPath('meta.total', 1);

        // Status + risk filters.
        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts?status=auto_blocked')
            ->assertOk()->assertJsonPath('meta.total', 1);
        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts?risk_level=high')
            ->assertOk()->assertJsonPath('meta.total', 1);

        // Pagination meta.
        $page = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts?per_page=2&page=2');
        $page->assertOk()
            ->assertJsonPath('meta.current_page', 2)
            ->assertJsonPath('meta.last_page', 2)
            ->assertJsonPath('meta.per_page', 2)
            ->assertJsonPath('meta.total', 3);
        $this->assertCount(1, $page->json('data'));
    }

    public function test_alert_detail_and_fake_ids_return_404(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $alert = $this->makeAlert($user);

        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts/' . $alert->id)
            ->assertOk()->assertJsonPath('data.id', $alert->id);

        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts/' . Str::uuid())
            ->assertNotFound();
        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/alerts/not-a-uuid')
            ->assertNotFound();
        $this->actingAs($admin, 'sanctum')
            ->patchJson('/api/admin/fraud/alerts/not-a-uuid/review', ['action' => 'approve'])
            ->assertNotFound();
    }

    public function test_stats_counts_legacy_buckets_and_rates(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $this->makeAlert($user, ['status' => 'approved', 'risk_score' => 10]);
        $this->makeAlert($user, ['status' => 'flagged', 'risk_score' => 50]);   // pending
        $this->makeAlert($user, ['status' => 'auto_blocked', 'risk_score' => 80]);
        $this->makeAlert($user, ['status' => 'dismissed', 'risk_score' => 40]);
        $this->makeAlert($user, ['status' => 'escalated', 'risk_score' => 95]);
        $this->makeAlert($user, ['status' => 'confirmed_fraud', 'risk_score' => 90]); // rejected

        $response = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/stats');

        $response->assertOk()
            ->assertJsonPath('data.total_checks', 6)
            ->assertJsonPath('data.pending', 1)
            ->assertJsonPath('data.approved', 1)
            ->assertJsonPath('data.rejected', 1)
            ->assertJsonPath('data.dismissed', 1)
            ->assertJsonPath('data.escalated', 1)
            ->assertJsonPath('data.auto_blocked', 1)
            ->assertJsonStructure(['data' => ['flagged_rate', 'avg_risk_score',
                'by_risk_level' => ['low', 'medium', 'high', 'critical']]]);
        // flagged = pending+escalated+auto_blocked+rejected = 4/6
        $this->assertEqualsWithDelta(66.67, $response->json('data.flagged_rate'), 0.01);
        $this->assertEqualsWithDelta((10 + 50 + 80 + 40 + 95 + 90) / 6, $response->json('data.avg_risk_score'), 0.01);
        $this->assertSame(1, $response->json('data.by_risk_level.low'));
        $this->assertSame(2, $response->json('data.by_risk_level.medium'));
        $this->assertSame(1, $response->json('data.by_risk_level.high'));
        $this->assertSame(2, $response->json('data.by_risk_level.critical'));
    }

    public function test_prd202_reason_filter_stats_cards_and_detail_fields(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $recent = $this->makeAlert($user, [
            'status' => 'auto_blocked', 'fraud_type' => 'velocity_check_failed',
            'ip_address' => '203.0.113.7', 'device_fingerprint' => 'fp-abc',
            'payment_method' => 'card', 'card_country' => 'NG', 'billing_country' => 'NG',
        ]);
        $this->makeAlert($user, ['status' => 'pending', 'fraud_type' => 'duplicate_ticket_attempt']);
        $old = $this->makeAlert($user, ['status' => 'pending', 'fraud_type' => 'velocity_check_failed']);
        $old->forceFill(['created_at' => now()->subDays(3)])->saveQuietly();

        // Reason filter narrows to the fraud_type vocabulary.
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?reason=duplicate_ticket_attempt')
            ->assertOk()->assertJsonPath('meta.total', 1);
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?reason=bogus')->assertUnprocessable();

        // Header cards: only the two recent flagged checks count in 24h.
        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/stats')
            ->assertOk()
            ->assertJsonPath('data.flagged_last_24h', 2)
            ->assertJsonPath('data.blocked_orders', 1);

        // Review detail carries stored buyer/device/payment context.
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts/' . $recent->id)
            ->assertOk()
            ->assertJsonPath('data.ip_address', '203.0.113.7')
            ->assertJsonPath('data.device_fingerprint', 'fp-abc')
            ->assertJsonPath('data.payment_method', 'card')
            ->assertJsonPath('data.card_country', 'NG');
    }

    public function test_canonical_endpoints_require_admin(): void
    {
        $user = $this->makeUser();
        $alert = $this->makeAlert($user);

        $this->actingAs($user, 'sanctum')->getJson('/api/admin/fraud/alerts')->assertForbidden();
        $this->actingAs($user, 'sanctum')->getJson('/api/admin/fraud/alerts/' . $alert->id)->assertForbidden();
        $this->actingAs($user, 'sanctum')->getJson('/api/admin/fraud/stats')->assertForbidden();
        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/admin/fraud/alerts/' . $alert->id . '/review', ['action' => 'approve'])
            ->assertForbidden();
    }

    // ------------------------------------------------------------------
    // PATCH /api/admin/fraud/alerts/{id}/review
    // ------------------------------------------------------------------

    public function test_review_approve_persists_reviewer_note_and_audit(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $alert = $this->makeAlert($user, ['status' => 'auto_blocked', 'risk_score' => 85]);

        $response = $this->actingAs($admin, 'sanctum')
            ->patchJson('/api/admin/fraud/alerts/' . $alert->id . '/review', [
                'action' => 'approve', 'note' => 'Verified with customer',
            ]);

        $response->assertOk()
            ->assertJsonPath('data.status', 'approved')
            ->assertJsonPath('data.reviewed_by.id', $admin->id)
            ->assertJsonPath('data.reviewed_by.name', $admin->name)
            ->assertJsonPath('data.review_note', 'Verified with customer');
        $this->assertNotNull($response->json('data.reviewed_at'));

        $alert->refresh();
        $this->assertSame('approved', $alert->status);
        $this->assertSame($admin->id, $alert->reviewed_by);
        $this->assertNotNull($alert->reviewed_at);

        $this->assertDatabaseHas('audit_logs', [
            'user_id' => $admin->id,
            'action' => 'fraud_review_approve',
            'target_id' => $alert->id,
        ]);
    }

    public function test_review_transitions_and_invalid_transition_422(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();

        // pending -> escalate -> reject
        $a = $this->makeAlert($user);
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$a->id}/review", ['action' => 'escalate'])
            ->assertOk()->assertJsonPath('data.status', 'escalated');
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$a->id}/review", ['action' => 'reject', 'note' => 'Confirmed fraud'])
            ->assertOk()->assertJsonPath('data.status', 'rejected');

        // rejected is terminal
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$a->id}/review", ['action' => 'approve'])
            ->assertStatus(422);

        // pending -> dismiss; dismissed is terminal
        $b = $this->makeAlert($user);
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$b->id}/review", ['action' => 'dismiss'])
            ->assertOk()->assertJsonPath('data.status', 'dismissed');
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$b->id}/review", ['action' => 'escalate'])
            ->assertStatus(422);

        // approved (auto) cannot be re-reviewed
        $c = $this->makeAlert($user, ['status' => 'approved', 'risk_score' => 5]);
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$c->id}/review", ['action' => 'reject'])
            ->assertStatus(422);

        // unknown action is a validation error
        $d = $this->makeAlert($user);
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$d->id}/review", ['action' => 'explode'])
            ->assertStatus(422);
    }

    public function test_approve_unblocks_delivery_resend(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $tier = $this->seedTier($user);
        $order = Order::factory()->create(['user_id' => $user->id, 'event_id' => $tier->event_id, 'status' => 'completed']);
        $ticket = Ticket::factory()->create([
            'user_id' => $user->id, 'order_id' => $order->id,
            'event_id' => $tier->event_id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
        ]);
        $alert = $this->makeAlert($user, ['order_id' => $order->id, 'status' => 'pending']);

        // Pending hold blocks delivery resend.
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/resend-delivery", ['channel' => 'email', 'recipient' => $user->email])
            ->assertStatus(403)->assertJsonPath('reason', 'fraud_held');

        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review", ['action' => 'approve'])
            ->assertOk();

        // Approved clears the hold.
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/resend-delivery", ['channel' => 'email', 'recipient' => $user->email])
            ->assertOk();
    }

    // ------------------------------------------------------------------
    // Checkout persistence
    // ------------------------------------------------------------------

    public function test_checkout_persists_approved_check_with_real_order(): void
    {
        $user = $this->makeUser(); // 30 days old, low risk
        $tier = $this->seedTier($user, 100.00);
        $this->mockPaystack();

        $response = $this->actingAs($user, 'sanctum')
            ->postJson('/api/checkout/create-payment-intent', [
                'event_id' => $tier->event_id, 'gateway' => 'paystack',
                'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
            ]);

        $response->assertOk();
        $event = FraudEvent::where('user_id', $user->id)->sole();
        $this->assertSame('approved', $event->status);
        $this->assertSame($response->json('order_id'), $event->order_id);
        $this->assertSame('low', $event->risk_level);
    }

    public function test_checkout_persists_pending_medium_and_blocked_high(): void
    {
        // Medium: new user + high value.
        $medium = $this->makeUser('attendee', 0);
        $tier = $this->seedTier($medium, 1000.00);
        $this->mockPaystack();
        $this->actingAs($medium, 'sanctum')
            ->postJson('/api/checkout/create-payment-intent', [
                'event_id' => $tier->event_id, 'gateway' => 'paystack',
                'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
            ])->assertOk();
        $mediumEvent = FraudEvent::where('user_id', $medium->id)->sole();
        $this->assertSame('pending', $mediumEvent->status);
        $this->assertNotNull($mediumEvent->order_id);
        $this->assertGreaterThanOrEqual(40, (int) $mediumEvent->risk_score);
        $this->assertNotEmpty($mediumEvent->fraud_factors);
        $this->assertArrayHasKey('code', $mediumEvent->fraud_factors[0]);

        // High: new user + high value + velocity => blocked, persisted, no order.
        $high = $this->makeUser('attendee', 0);
        $tier2 = $this->seedTier($high, 15000.00);
        Order::factory()->count(4)->create(['user_id' => $high->id, 'created_at' => now()->subMinutes(5)]);
        $this->actingAs($high, 'sanctum')
            ->postJson('/api/checkout/create-payment-intent', [
                'event_id' => $tier2->event_id, 'gateway' => 'paystack',
                'items' => [['ticket_tier_id' => $tier2->id, 'quantity' => 1]],
            ])->assertStatus(403);
        $blocked = FraudEvent::where('user_id', $high->id)->sole();
        $this->assertSame('auto_blocked', $blocked->status);
        $this->assertNull($blocked->order_id);
        $this->assertGreaterThanOrEqual(70, (int) $blocked->risk_score);
        $this->assertContains($blocked->risk_level, ['high', 'critical']);
    }

    // ------------------------------------------------------------------
    // POST /api/fraud/detect + velocity
    // ------------------------------------------------------------------

    public function test_detect_persists_approved_and_scores_without_sift(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $order = Order::factory()->create(['user_id' => $user->id]);

        // Clean transaction: approved AND persisted (denominator).
        $response = $this->actingAs($admin, 'sanctum')->postJson('/api/fraud/detect', [
            'user_id' => $user->id, 'order_id' => $order->id,
            'email' => $user->email, 'amount' => 5000, 'currency' => 'NGN',
            'reference' => 'ref_clean_1', 'provider' => 'paystack',
        ]);
        $response->assertOk()->assertJsonPath('decision', 'approve');
        $event = FraudEvent::where('payment_intent_id', 'ref_clean_1')->sole();
        $this->assertSame('approved', $event->status);
        $this->assertSame($order->id, $event->order_id);
        $this->assertSame($user->id, $event->user_id);
        $this->assertSame('paystack', $event->payment_gateway);

        // Velocity + card testing (no Sift configured): meaningful score,
        // blocked, never score 0/low.
        Order::factory()->count(6)->create([
            'user_id' => $user->id, 'status' => 'failed', 'created_at' => now()->subMinutes(10),
        ]);
        $blocked = $this->actingAs($admin, 'sanctum')->postJson('/api/fraud/detect', [
            'user_id' => $user->id, 'order_id' => $order->id,
            'amount' => 5000, 'reference' => 'ref_hot_1', 'provider' => 'paystack',
        ]);
        $blocked->assertOk()->assertJsonPath('decision', 'block');
        $this->assertGreaterThanOrEqual(70, $blocked->json('risk_score'));
        $hot = FraudEvent::where('payment_intent_id', 'ref_hot_1')->sole();
        $this->assertSame('auto_blocked', $hot->status);
        $this->assertContains($hot->risk_level, ['high', 'critical']);
    }

    public function test_detect_single_weak_flag_does_not_auto_block(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();

        // Ticket-count limit alone is one signal: review/pending at most.
        $response = $this->actingAs($admin, 'sanctum')->postJson('/api/fraud/detect', [
            'user_id' => $user->id, 'amount' => 5000,
            'reference' => 'ref_weak_1', 'provider' => 'flutterwave',
            'ticket_count' => 50,
        ]);

        $response->assertOk();
        $this->assertNotSame('block', $response->json('decision'));
        $event = FraudEvent::where('payment_intent_id', 'ref_weak_1')->sole();
        $this->assertNotSame('auto_blocked', $event->status);
        $this->assertNull($event->order_id);
    }

    public function test_detect_validates_uuids_and_qr_code_data(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $tier = $this->seedTier($user);
        $order = Order::factory()->create(['user_id' => $user->id]);
        foreach (range(1, 2) as $i) {
            Ticket::factory()->create([
                'order_id' => Order::factory()->create(['user_id' => $user->id])->id,
                'ticket_tier_id' => $tier->id, 'qr_code_data' => 'DUP_QR_X', 'status' => 'valid',
            ]);
        }

        // Integer user_id (legacy contract) is rejected, not silently stored.
        $this->actingAs($admin, 'sanctum')->postJson('/api/fraud/detect', [
            'user_id' => 42, 'amount' => 100, 'reference' => 'r1', 'provider' => 'paystack',
        ])->assertStatus(422);
        // Gateway reference is not an order id.
        $this->actingAs($admin, 'sanctum')->postJson('/api/fraud/detect', [
            'user_id' => $user->id, 'order_id' => 'ref_not_uuid',
            'amount' => 100, 'reference' => 'r2', 'provider' => 'paystack',
        ])->assertStatus(422);
        // Nonexistent order UUID fails validation (fail-closed).
        $this->actingAs($admin, 'sanctum')->postJson('/api/fraud/detect', [
            'user_id' => $user->id, 'order_id' => (string) Str::uuid(),
            'amount' => 100, 'reference' => 'r3', 'provider' => 'paystack',
        ])->assertStatus(422);

        // qr_code_data actually runs the duplicate check.
        $response = $this->actingAs($admin, 'sanctum')->postJson('/api/fraud/detect', [
            'user_id' => $user->id, 'order_id' => $order->id, 'amount' => 100,
            'reference' => 'ref_dup_1', 'provider' => 'paystack',
            'ticket_tier_id' => $tier->id, 'qr_code_data' => 'DUP_QR_X',
        ]);
        $response->assertOk()->assertJsonPath('duplicate_ticket', true);
        $this->assertContains('duplicate_ticket_detected', $response->json('flags'));
    }

    public function test_detect_persistence_failure_is_error_not_silent_decision(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();

        FraudEvent::creating(function () {
            throw new \RuntimeException('simulated persistence failure');
        });

        $response = $this->actingAs($admin, 'sanctum')->postJson('/api/fraud/detect', [
            'user_id' => $user->id, 'amount' => 100,
            'reference' => 'ref_fail_1', 'provider' => 'paystack',
        ]);

        $response->assertStatus(500);
        $this->assertNull($response->json('decision'));
    }

    public function test_velocity_requires_uuid_user_id(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        Order::factory()->count(5)->create(['user_id' => $user->id, 'created_at' => now()->subMinutes(10)]);

        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/fraud/velocity', ['user_id' => $user->id, 'amount' => 1000])
            ->assertOk()->assertJsonPath('exceeded', true);
        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/fraud/velocity', ['user_id' => 42, 'amount' => 1000])
            ->assertStatus(422);
    }

    public function test_legacy_endpoints_still_work(): void
    {
        $admin = $this->makeUser('admin');
        $user = $this->makeUser();
        $alert = $this->makeAlert($user, ['status' => 'flagged', 'risk_level' => 'high', 'risk_score' => 85]);

        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/fraud/flagged-transactions')
            ->assertOk()
            ->assertJsonStructure(['data' => ['data' => ['*' => ['id', 'user_id', 'risk_score', 'status', 'fraud_type']]]]);
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/transaction-details/' . $alert->id)
            ->assertOk()->assertJsonPath('data.id', $alert->id);
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/transaction-details/not-a-uuid')
            ->assertNotFound();
    }
}

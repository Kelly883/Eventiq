<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Delivery\Services\TicketResendService;
use App\Features\OfflineSync\Models\OfflineSyncInboxItem;
use App\Features\OfflineSync\Services\OfflineSyncEngine;
use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payment\Services\PaymentMethodCaptureService;
use App\Features\Refunds\Enums\RefundStatusEnum;
use App\Features\Refunds\Jobs\ProcessRefundJob;
use App\Features\Refunds\Models\RefundAppeal;
use App\Features\Refunds\Models\RefundRequest;
use App\Features\Refunds\Services\RefundService;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Slice C backend regression tests (2026-12-30): attendee submit
 * paths converted from DB::transaction + lockForUpdate (SQLSTATE
 * 25P02 on the Neon pooler) to autocommit conditional claims, plus
 * profile email_verified, dashboard banner/ISO datetimes, and
 * double-submit unique-race recovery. Gateways/mail/queue faked;
 * no real payment or refund is executed.
 */
class UserDashboardAudit20261230Test extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['dashboard-overview', 'my-tickets', 'favorites', 'organizer-follow', 'refund-request', 'delivery-resend'] as $key) {
            RateLimiter::for($key, fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        }
    }

    private function makeTicket(User $user, array $eventAttrs = []): Ticket
    {
        $organizer = $user->organizer()->firstOrCreate([], ['displayName' => $user->name]);
        $event = Event::factory()->create(array_merge([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(7),
            'end_datetime' => now()->addDays(8),
            'currency' => 'NGN',
            'banner_image_url' => 'https://example.test/banner.jpg',
        ], $eventAttrs));
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'quantity' => 100, 'sold_count' => 0, 'price' => 5000,
        ]);
        $order = Order::create([
            'user_id' => $user->id, 'event_id' => $event->id,
            'total_amount' => 5000, 'currency' => 'NGN', 'status' => 'completed',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_' . Str::uuid(),
            'gateway_transaction_id' => 'tx_' . Str::uuid(),
            'billing_email' => $user->email,
        ]);
        \App\Features\Checkout\Models\Payment::create([
            'order_id' => $order->id, 'user_id' => $user->id,
            'payment_intent_id' => $order->payment_intent_id,
            'gateway_transaction_id' => $order->gateway_transaction_id,
            'amount' => 5000, 'currency' => 'NGN', 'status' => 'success',
            'gateway' => 'paystack',
        ]);

        return Ticket::factory()->create([
            'user_id' => $user->id, 'event_id' => $event->id,
            'ticket_tier_id' => $tier->id, 'order_id' => $order->id,
            'status' => 'valid', 'attendee_name' => $user->name,
            'attendee_email' => $user->email,
        ]);
    }

    public function test_profile_email_verified_from_flag_or_timestamp(): void
    {
        $flagOnly = User::factory()->create(['emailVerified' => true, 'email_verified_at' => null]);
        $this->actingAs($flagOnly, 'sanctum')->getJson('/api/users/me/profile')
            ->assertOk()->assertJsonPath('data.email_verified', true);

        $stampOnly = User::factory()->create(['emailVerified' => false, 'email_verified_at' => now()]);
        $this->actingAs($stampOnly, 'sanctum')->getJson('/api/users/me/profile')
            ->assertOk()->assertJsonPath('data.email_verified', true);

        $neither = User::factory()->create(['emailVerified' => false, 'email_verified_at' => null]);
        $this->actingAs($neither, 'sanctum')->getJson('/api/users/me/profile')
            ->assertOk()->assertJsonPath('data.email_verified', false);
    }

    public function test_payment_method_readd_as_default_and_restore_former_default(): void
    {
        $user = User::factory()->create();
        $payload = [
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'pm_alpha', 'last_four' => '4242',
            'brand' => 'visa', 'is_default' => true,
        ];
        $this->actingAs($user, 'sanctum')->postJson('/api/user/payment-methods', $payload)
            ->assertCreated();
        $alpha = PaymentMethod::where('gateway_payment_method_id', 'pm_alpha')->firstOrFail();
        $this->assertTrue($alpha->is_default);

        // Second method becomes default.
        $this->actingAs($user, 'sanctum')->postJson('/api/user/payment-methods', array_merge($payload, [
            'gateway_payment_method_id' => 'pm_beta',
        ]))->assertCreated();
        $beta = PaymentMethod::where('gateway_payment_method_id', 'pm_beta')->firstOrFail();
        $this->assertTrue($beta->fresh()->is_default);
        $this->assertFalse($alpha->fresh()->is_default);

        // Re-adding alpha as default must not collide with the
        // partial one-default unique index (previously a 500).
        $this->actingAs($user, 'sanctum')->postJson('/api/user/payment-methods', $payload)
            ->assertCreated();
        $this->assertTrue($alpha->fresh()->is_default);
        $this->assertFalse($beta->fresh()->is_default);
        $this->assertSame(1, PaymentMethod::where('user_id', $user->id)
            ->where('gateway', 'paystack')->where('is_default', true)->count());
        $this->assertSame($alpha->id, $user->fresh()->default_payment_method_id);

        // Delete the default, make beta default, then re-add alpha
        // (trashed former default) as default: restore must not
        // collide either.
        $alpha->delete();
        $beta->fresh()->setDefault();
        $this->actingAs($user, 'sanctum')->postJson('/api/user/payment-methods', $payload)
            ->assertCreated();
        $this->assertNull($alpha->fresh()->deleted_at);
        $this->assertTrue($alpha->fresh()->is_default);
        $this->assertSame(1, PaymentMethod::where('user_id', $user->id)
            ->where('gateway', 'paystack')->where('is_default', true)->count());
    }

    public function test_capture_restore_former_default_does_not_collide(): void
    {
        $user = User::factory()->create();
        $verification = ['data' => [
            'currency' => 'NGN',
            'customer' => ['email' => $user->email, 'customer_code' => 'CUS_1'],
            'authorization' => [
                'authorization_code' => 'AUTH_restore_1', 'reusable' => true,
                'signature' => 'SIG_restore', 'last4' => '4242',
                'exp_month' => '12', 'exp_year' => '2030',
            ],
        ]];
        $capture = app(PaymentMethodCaptureService::class);
        $method = $capture->capture($user, 'paystack', $verification);
        $this->assertNotNull($method);
        $this->assertTrue($method->is_default);

        // Another method takes default, captured one is deleted,
        // then a NEW order (created after deletion) re-captures it.
        $other = PaymentMethod::factory()->for($user)->create(['gateway' => 'paystack']);
        $other->setDefault();
        $method->forceFill(['is_default' => true])->saveQuietly();
        // Simulate the trashed row still carrying the default flag
        // while $other is the live default: clear live flag first
        // to satisfy the index, delete, then restore flag on trash.
        $method->forceFill(['is_default' => false])->saveQuietly();
        $method->delete();
        PaymentMethod::withTrashed()->whereKey($method->id)->update(['is_default' => true, 'deleted_at' => now()->subMinutes(5)]);

        $order = Order::create([
            'user_id' => $user->id, 'event_id' => Event::factory()->create()->id,
            'total_amount' => 100, 'currency' => 'NGN', 'status' => 'completed',
            'payment_gateway' => 'paystack',
        ]);
        $restored = $capture->capture($user, 'paystack', $verification, $order->id);
        $this->assertNotNull($restored);
        $this->assertNull($restored->fresh()->deleted_at);
        $this->assertSame(1, PaymentMethod::where('user_id', $user->id)
            ->where('gateway', 'paystack')->where('is_default', true)->count());
    }

    public function test_refund_request_idempotent_replay_and_appeal_claim(): void
    {
        Queue::fake();
        $user = User::factory()->create(['emailVerified' => true]);
        $ticket = $this->makeTicket($user);
        $service = app(RefundService::class);

        $first = $service->requestRefund((string) $user->id, (string) $ticket->id,
            'event_cancelled', 'original_payment_method', null, 'audit-key-1');
        $replay = $service->requestRefund((string) $user->id, (string) $ticket->id,
            'event_cancelled', 'original_payment_method', null, 'audit-key-1');
        $this->assertSame($first->id, $replay->id);
        $this->assertSame(1, RefundRequest::count());

        // Appeal: rejected -> pending exactly once, count increments.
        $first->forceFill([
            'status' => RefundStatusEnum::REJECTED,
            'reviewed_at' => now(), 'appeal_count' => 0,
        ])->save();
        $appealed = $service->appeal((string) $first->id, (string) $user->id, 'Please reconsider');
        $this->assertSame(RefundStatusEnum::PENDING, $appealed->status);
        $this->assertSame(1, $appealed->appeal_count);
        $this->assertSame(1, RefundAppeal::count());

        // Second appeal while pending is a 422, not a double count.
        try {
            $service->appeal((string) $first->id, (string) $user->id, 'Again');
            $this->fail('Expected appeal rejection');
        } catch (\RuntimeException $e) {
            $this->assertSame(422, $e->getCode());
        }
        $this->assertSame(1, RefundAppeal::count());
        $this->assertSame(1, $first->fresh()->appeal_count);
    }

    public function test_refund_replay_redispatches_approved_unclaimed(): void
    {
        Queue::fake();
        $user = User::factory()->create(['emailVerified' => true]);
        $ticket = $this->makeTicket($user);
        $service = app(RefundService::class);

        $first = $service->requestRefund((string) $user->id, (string) $ticket->id,
            'event_cancelled', 'original_payment_method', null, 'audit-key-2');
        // Simulate auto-approval whose dispatch was lost.
        $first->forceFill(['status' => RefundStatusEnum::APPROVED])->save();
        Queue::assertNotPushed(ProcessRefundJob::class);

        $service->requestRefund((string) $user->id, (string) $ticket->id,
            'event_cancelled', 'original_payment_method', null, 'audit-key-2');
        Queue::assertPushed(ProcessRefundJob::class, 1);
    }

    public function test_dashboard_overview_banner_and_iso_datetimes(): void
    {
        $user = User::factory()->create();
        $ticket = $this->makeTicket($user);

        $overview = $this->actingAs($user, 'sanctum')
            ->getJson('/api/users/me/dashboard-overview')->assertOk();
        $overview->assertJsonPath('data.nextUpcomingEvent.banner_image_url', 'https://example.test/banner.jpg');
        $overview->assertJsonPath('data.nextUpcomingEvent.image', 'https://example.test/banner.jpg');
        $overview->assertJsonPath('data.upcoming_events.0.banner_image_url', 'https://example.test/banner.jpg');
        $this->assertMatchesRegularExpression(
            '/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/',
            $overview->json('data.nextUpcomingEvent.start_datetime')
        );
        $this->assertMatchesRegularExpression(
            '/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/',
            $overview->json('data.recentActivity.0.purchased_at')
        );

        $mine = $this->actingAs($user, 'sanctum')->getJson('/api/my-tickets')->assertOk();
        $this->assertMatchesRegularExpression(
            '/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/',
            $mine->json('data.0.event_start')
        );
        $this->assertSame($ticket->id, $mine->json('data.0.id'));
    }

    public function test_favorites_and_follow_double_submit_idempotent(): void
    {
        $user = User::factory()->create();
        $ticket = $this->makeTicket($user);
        $eventId = $ticket->event_id;

        $this->actingAs($user, 'sanctum')->postJson('/api/favorites', ['event_id' => $eventId])
            ->assertCreated();
        $this->actingAs($user, 'sanctum')->postJson('/api/favorites', ['event_id' => $eventId])
            ->assertCreated();
        $this->assertSame(1, \App\Models\Favorite::where('user_id', $user->id)->count());

        $organizer = Organizer::where('id', $ticket->event->organizer_id)->firstOrFail();
        $organizer->forceFill(['isPublic' => true])->save();
        $other = User::factory()->create();
        $this->actingAs($other, 'sanctum')->postJson("/api/organizers/{$organizer->id}/follow")
            ->assertOk()->assertJsonPath('data.isFollowing', true);
        $this->actingAs($other, 'sanctum')->postJson("/api/organizers/{$organizer->id}/follow")
            ->assertOk()->assertJsonPath('data.followerCount', 1);
    }

    public function test_ticket_resend_claim_increments_once_and_max_attempts(): void
    {
        Queue::fake();
        $user = User::factory()->create();
        $ticket = $this->makeTicket($user);
        $service = app(TicketResendService::class);

        $first = $service->resend($ticket, 'dashboard', null, $user);
        $this->assertTrue($first['ok']);
        $this->assertSame(1, $first['event']->attempt_count);

        // Age the pending attempt past the in-progress window.
        DeliveryEvent::whereKey($first['event']->id)
            ->update(['last_attempt_at' => now()->subMinutes(5), 'status' => 'failed']);
        $second = $service->resend($ticket->fresh(), 'dashboard', null, $user);
        $this->assertTrue($second['ok']);
        $this->assertSame(2, $second['event']->attempt_count);
        $this->assertSame(1, DeliveryEvent::where('ticket_id', $ticket->id)
            ->where('channel', 'dashboard')->count());

        DeliveryEvent::whereKey($first['event']->id)
            ->update(['attempt_count' => 3, 'status' => 'failed']);
        $third = $service->resend($ticket->fresh(), 'dashboard', null, $user);
        $this->assertFalse($third['ok']);
        $this->assertSame('max_attempts_exceeded', $third['reason']);
    }

    public function test_offline_apply_claim_and_enqueue_idempotent(): void
    {
        $engine = app(OfflineSyncEngine::class);
        $item = $engine->enqueue('device-1', 'check_in', 'entity-1', 'mut-1', []);
        $again = $engine->enqueue('device-1', 'check_in', 'entity-1', 'mut-1', []);
        $this->assertSame($item->id, $again->id);
        $this->assertSame(1, OfflineSyncInboxItem::count());

        // Unknown ticket -> conflict, terminal, attempts counted once.
        $actor = User::factory()->create();
        $result = $engine->applySingle($item, $actor);
        $this->assertSame('conflict', $result['status']);
        $fresh = $item->fresh();
        $this->assertSame('conflict', $fresh->status);
        $this->assertSame(1, (int) $fresh->attempts);
        $this->assertSame('not_found', $fresh->server_state['status'] ?? null);
    }
}

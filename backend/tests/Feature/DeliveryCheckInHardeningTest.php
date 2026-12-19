<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Checkout\Services\OrderFulfilmentService;
use App\Features\Delivery\Jobs\RetryFailedDeliveryJob;
use App\Features\Delivery\Jobs\SendTicketDeliveryJob;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\OfflineSync\Services\OfflineSyncEngine;
use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use App\Services\TicketDeliveryService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Regression coverage for the delivery / my-tickets / venue-scan
 * hardening pass: one shared check-in service, one canonical guarded
 * resend, admin delivery endpoints, truthful delivery state.
 */
class DeliveryCheckInHardeningTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['delivery-status', 'delivery-resend', 'my-tickets', 'dashboard-overview',
            'venue-manual-check-in', 'venue-check-in-search', 'qr-check-in', 'refund-status'] as $name) {
            RateLimiter::for($name, fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        }
    }

    private function makeUser(string $role = 'attendee'): User
    {
        Role::firstOrCreate(['name' => $role], ['description' => $role]);
        $user = User::factory()->create(['emailVerified' => true]);
        $user->organizer()->firstOrCreate([], ['displayName' => $user->name ?? 'Test User']);
        if (in_array($role, ['admin', 'venue_staff', 'organizer'], true)) {
            $r = Role::firstOrCreate(['name' => $role], ['description' => $role, 'isSystemRole' => true]);
            if (! $user->roles()->where('name', $role)->exists()) {
                $user->roles()->attach($r);
            }
        }

        return $user;
    }

    /** @return array{owner:User,event:Event,tier:TicketTier,staff:User} */
    private function seedEvent(array $eventOverrides = []): array
    {
        $owner = $this->makeUser('organizer');
        $event = Event::factory()->create(array_merge([
            'organizer_id' => $owner->organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(7),
            'end_datetime' => now()->addDays(7)->addHours(4),
        ], $eventOverrides));
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'quantity' => 100, 'sold_count' => 0, 'price' => 15000,
        ]);
        $staff = $this->makeUser('venue_staff');
        $event->venueStaff()->attach($staff->id);

        return ['owner' => $owner, 'event' => $event, 'tier' => $tier, 'staff' => $staff];
    }

    private function seedTicket(array $seed, ?User $buyer = null, array $overrides = []): Ticket
    {
        $buyer ??= $this->makeUser();
        $order = Order::create([
            'user_id' => $buyer->id,
            'event_id' => $seed['event']->id,
            'total_amount' => 15000, 'currency' => 'NGN', 'status' => 'completed',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_' . Str::uuid(),
        ]);

        return Ticket::factory()->create(array_merge([
            'user_id' => $buyer->id,
            'event_id' => $seed['event']->id,
            'ticket_tier_id' => $seed['tier']->id,
            'order_id' => $order->id,
            'status' => 'valid',
            'ticket_id' => 'TCK-' . Str::uuid(),
            'attendee_name' => $buyer->name,
            'attendee_email' => $buyer->email,
        ], $overrides));
    }

    private function fraudHold(Ticket $ticket, bool $orderLevel = true): FraudEvent
    {
        return FraudEvent::factory()->create([
            'order_id' => $orderLevel ? $ticket->order_id : null,
            'ticket_id' => $orderLevel ? null : $ticket->id,
            'user_id' => $ticket->user_id,
            'fraud_type' => 'velocity',
            'status' => 'pending',
        ]);
    }

    // ── Shared check-in service paths ────────────────────────────────

    public function test_offline_apply_check_in_respects_order_level_fraud_hold(): void
    {
        $seed = $this->seedEvent();
        $ticket = $this->seedTicket($seed);
        $this->fraudHold($ticket);

        $engine = new OfflineSyncEngine();
        $item = $engine->enqueue('device-1', 'check_in', (string) $ticket->id, 'mut-fraud-1', [
            'ticket_id' => $ticket->id,
            'event_id' => $seed['event']->id,
            'scanned_at' => now()->toIso8601String(),
        ]);
        $result = $engine->applySingle($item, $seed['staff']);

        $this->assertSame('conflict', $result['status']);
        $this->assertStringContainsStringIgnoringCase('fraud', $result['error'] ?? '');
        $this->assertSame('valid', $ticket->fresh()->status);
        $this->assertFalse((bool) $ticket->fresh()->checked_in);
    }

    public function test_offline_apply_check_in_event_mismatch_conflicts(): void
    {
        $seed = $this->seedEvent();
        $other = $this->seedEvent();
        $ticket = $this->seedTicket($seed);

        $engine = new OfflineSyncEngine();
        $item = $engine->enqueue('device-1', 'check_in', (string) $ticket->id, 'mut-mismatch-1', [
            'ticket_id' => $ticket->id,
            'event_id' => $other['event']->id,
        ]);
        $result = $engine->applySingle($item, $seed['owner']);

        $this->assertSame('conflict', $result['status']);
        $this->assertSame('valid', $ticket->fresh()->status);
    }

    public function test_venue_store_manual_tck_code_case_insensitive_and_duplicate(): void
    {
        $seed = $this->seedEvent();
        $ticket = $this->seedTicket($seed);

        $response = $this->actingAs($seed['staff'], 'sanctum')->postJson('/api/venue/check-in', [
            'ticket_code' => strtolower($ticket->ticket_id),
            'event_id' => $seed['event']->id,
            'scanned_at' => now()->toIso8601String(),
            'client_mutation_id' => 'mut-store-1',
        ]);
        $response->assertOk()->assertJsonPath('success', true);
        $this->assertSame('checked_in', $ticket->fresh()->status);
        $this->assertTrue(AuditLog::where('action', 'check_in')->where('target_id', $ticket->id)->exists());

        $again = $this->actingAs($seed['staff'], 'sanctum')->postJson('/api/venue/check-in', [
            'ticket_code' => strtoupper($ticket->ticket_id),
            'event_id' => $seed['event']->id,
            'scanned_at' => now()->toIso8601String(),
            'client_mutation_id' => 'mut-store-2',
        ]);
        $again->assertStatus(422)->assertJsonPath('is_duplicate', true);
    }

    public function test_venue_store_fraud_hold_and_event_mismatch(): void
    {
        $seed = $this->seedEvent();
        $other = $this->seedEvent();
        $ticket = $this->seedTicket($seed);
        $this->fraudHold($ticket);

        $this->actingAs($seed['staff'], 'sanctum')->postJson('/api/venue/check-in', [
            'ticket_code' => $ticket->ticket_id,
            'event_id' => $seed['event']->id,
            'scanned_at' => now()->toIso8601String(),
            'client_mutation_id' => 'mut-store-fraud',
        ])->assertStatus(403)->assertJsonPath('reason', 'fraud_held');
        $this->assertSame('valid', $ticket->fresh()->status);

        $clean = $this->seedTicket($seed);
        $this->actingAs($seed['owner'], 'sanctum')->postJson('/api/venue/check-in', [
            'ticket_code' => $clean->ticket_id,
            'event_id' => $other['event']->id,
            'scanned_at' => now()->toIso8601String(),
            'client_mutation_id' => 'mut-store-mismatch',
        ])->assertStatus(422)->assertJsonPath('reason', 'event_mismatch');
        $this->assertSame('valid', $clean->fresh()->status);
    }

    public function test_manual_check_in_lowercase_tck_and_ended_event(): void
    {
        $seed = $this->seedEvent();
        $ticket = $this->seedTicket($seed);

        $this->actingAs($seed['staff'], 'sanctum')->postJson('/api/venue/check-in/manual', [
            'event_id' => $seed['event']->id,
            'ticket_id' => strtolower($ticket->ticket_id),
        ])->assertOk()->assertJsonPath('data.status', 'checked_in');

        $ended = $this->seedEvent([
            'start_datetime' => now()->subDays(2),
            'end_datetime' => now()->subDay(),
        ]);
        $late = $this->seedTicket($ended);
        $this->actingAs($ended['staff'], 'sanctum')->postJson('/api/venue/check-in/manual', [
            'event_id' => $ended['event']->id,
            'ticket_id' => $late->ticket_id,
        ])->assertStatus(422)->assertJsonPath('reason', 'event_ended');
        $this->assertSame('valid', $late->fresh()->status);
    }

    public function test_history_includes_organizer_own_events(): void
    {
        $seed = $this->seedEvent();
        $ticket = $this->seedTicket($seed);
        $this->actingAs($seed['staff'], 'sanctum')->postJson('/api/venue/check-in/manual', [
            'event_id' => $seed['event']->id,
            'ticket_id' => $ticket->ticket_id,
        ])->assertOk();

        // Organizer owns the event but is not assigned venue staff.
        $response = $this->actingAs($seed['owner'], 'sanctum')
            ->getJson('/api/venue/check-ins/history?event_id=' . $seed['event']->id);
        $response->assertOk();
        $this->assertGreaterThanOrEqual(1, $response->json('meta.total'));
    }

    public function test_check_ins_index_and_search_are_bounded(): void
    {
        $seed = $this->seedEvent();
        for ($i = 0; $i < 55; $i++) {
            $this->seedTicket($seed, null, ['attendee_name' => 'Bounded Attendee ' . $i]);
        }

        $index = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-ins?event_id=' . $seed['event']->id);
        $index->assertOk();
        $this->assertLessThanOrEqual(50, count($index->json('data')));
        $this->assertSame(55, $index->json('meta.total'));

        $search = $this->actingAs($seed['staff'], 'sanctum')
            ->getJson('/api/venue/check-ins/search?q=Bounded&event_id=' . $seed['event']->id);
        $search->assertOk();
        $this->assertLessThanOrEqual(50, count($search->json('results')));
        $this->assertSame(55, $search->json('total'));
    }

    // ── My tickets payload ───────────────────────────────────────────

    public function test_my_tickets_refund_payload_fraud_flag_and_no_verify_url(): void
    {
        $seed = $this->seedEvent();
        $buyer = $this->makeUser();
        $held = $this->seedTicket($seed, $buyer);
        $this->fraudHold($held);
        $pending = $this->seedTicket($seed, $buyer);
        $refund = RefundRequest::factory()->create([
            'ticket_id' => $pending->id,
            'order_id' => $pending->order_id,
            'user_id' => $buyer->id,
            'event_id' => $seed['event']->id,
            'status' => 'pending',
        ]);
        $clean = $this->seedTicket($seed, $buyer);

        $response = $this->actingAs($buyer, 'sanctum')->getJson('/api/my-tickets?per_page=50');
        $response->assertOk();
        $rows = collect($response->json('data'))->keyBy('id');

        $this->assertNull($rows[$clean->id]['qr_verify_url']);
        $this->assertNotEmpty($rows[$clean->id]['qr_code_data']);
        $this->assertTrue($rows[$clean->id]['refund_eligible']);
        $this->assertFalse($rows[$clean->id]['fraud_held']);

        $this->assertTrue($rows[$held->id]['fraud_held']);
        $this->assertFalse($rows[$held->id]['refund_eligible']);

        $this->assertSame($refund->id, $rows[$pending->id]['refund_request_id']);
        $this->assertSame('pending', $rows[$pending->id]['refund_status']);
        $this->assertFalse($rows[$pending->id]['refund_eligible']);
    }

    public function test_my_tickets_past_event_not_refund_eligible_and_dashboard_excludes_held(): void
    {
        $past = $this->seedEvent([
            'start_datetime' => now()->subDays(2),
            'end_datetime' => now()->subDay(),
        ]);
        $buyer = $this->makeUser();
        $pastTicket = $this->seedTicket($past, $buyer);

        $seed = $this->seedEvent();
        $held = $this->seedTicket($seed, $buyer);
        $this->fraudHold($held);
        $usable = $this->seedTicket($seed, $buyer);

        $rows = collect($this->actingAs($buyer, 'sanctum')
            ->getJson('/api/my-tickets?per_page=50')->assertOk()->json('data'))->keyBy('id');
        $this->assertFalse($rows[$pastTicket->id]['refund_eligible']);
        $this->assertSame('ended', $rows[$pastTicket->id]['display_status']);

        $overview = $this->actingAs($buyer, 'sanctum')
            ->getJson('/api/users/me/dashboard-overview')->assertOk();
        // Only the clean upcoming ticket counts as usable.
        $this->assertSame(1, $overview->json('data.upcomingTickets'));
    }

    // ── Canonical resend ─────────────────────────────────────────────

    public function test_resend_variants_guarded_and_dispatch_job(): void
    {
        Queue::fake();
        $seed = $this->seedEvent();
        $buyer = $this->makeUser();
        $void = $this->seedTicket($seed, $buyer, ['status' => 'void']);
        $held = $this->seedTicket($seed, $buyer);
        $this->fraudHold($held);
        $clean = $this->seedTicket($seed, $buyer);

        foreach (['resend-email', 'resend-sms', 'resend-dashboard'] as $variant) {
            $this->actingAs($buyer, 'sanctum')
                ->postJson("/api/tickets/{$void->id}/{$variant}")
                ->assertStatus(403);
            $this->actingAs($buyer, 'sanctum')
                ->postJson("/api/tickets/{$held->id}/{$variant}")
                ->assertStatus(403)->assertJsonPath('reason', 'fraud_held');
        }

        // Uppercase TCK- code resolves; job actually dispatched.
        $this->actingAs($buyer, 'sanctum')
            ->postJson('/api/tickets/' . strtoupper($clean->ticket_id) . '/resend-email')
            ->assertOk()->assertJsonPath('data.success', true)
            ->assertJsonPath('data.status', 'pending');
        Queue::assertPushed(SendTicketDeliveryJob::class);
        $this->assertDatabaseHas('delivery_events', [
            'ticket_id' => $clean->id, 'channel' => 'email', 'status' => 'pending',
        ]);
    }

    public function test_resend_email_preference_off_is_refused(): void
    {
        Queue::fake();
        $seed = $this->seedEvent();
        $buyer = $this->makeUser();
        DeliveryPreferences::create([
            'user_id' => $buyer->id,
            'email_ticket_updates' => false,
        ]);
        $ticket = $this->seedTicket($seed, $buyer);

        $this->actingAs($buyer, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/resend-email")
            ->assertStatus(403)->assertJsonPath('reason', 'email_preference_off');
        Queue::assertNotPushed(SendTicketDeliveryJob::class);
    }

    public function test_fake_ids_return_404_not_500(): void
    {
        $buyer = $this->makeUser();
        $this->actingAs($buyer, 'sanctum')->getJson('/api/tickets/not-a-uuid/delivery-status')->assertNotFound();
        $this->actingAs($buyer, 'sanctum')->postJson('/api/tickets/not-a-uuid/resend-delivery', [
            'channel' => 'email', 'recipient' => $buyer->email,
        ])->assertNotFound();
        $this->actingAs($buyer, 'sanctum')->postJson('/api/tickets/TCK-nope/resend-email')->assertNotFound();
        $this->actingAs($buyer, 'sanctum')->getJson('/api/refunds/status/not-a-uuid')->assertNotFound();
        $this->actingAs($buyer, 'sanctum')->getJson('/api/tickets/not-a-uuid/details')->assertStatus(400);
    }

    public function test_delivery_status_after_resend_serializes_next_retry(): void
    {
        Queue::fake();
        $seed = $this->seedEvent();
        $buyer = $this->makeUser();
        $ticket = $this->seedTicket($seed, $buyer);

        $this->actingAs($buyer, 'sanctum')->postJson("/api/tickets/{$ticket->id}/resend-delivery", [
            'channel' => 'email', 'recipient' => $buyer->email,
        ])->assertOk()->assertJsonPath('data.status', 'pending');
        Queue::assertPushed(SendTicketDeliveryJob::class);

        $status = $this->actingAs($buyer, 'sanctum')
            ->getJson("/api/tickets/{$ticket->id}/delivery-status")->assertOk();
        $this->assertNotNull($status->json('data.delivery_history.0.next_retry_at'));
    }

    public function test_send_job_marks_event_truthfully_on_failure_and_success(): void
    {
        $seed = $this->seedEvent();
        $buyer = $this->makeUser();
        $ticket = $this->seedTicket($seed, $buyer);
        $event = DeliveryEvent::create([
            'ticket_id' => $ticket->id, 'user_id' => $buyer->id,
            'event_id' => $ticket->event_id, 'order_id' => $ticket->order_id,
            'channel' => 'sms', 'status' => 'pending',
            'ticket_reference' => $ticket->ticket_id, 'recipient' => '+10000000000',
            'attempt_count' => 3, 'max_attempts' => 3,
        ]);

        $failing = \Mockery::mock(TicketDeliveryService::class);
        $failing->shouldReceive('send')->andReturn(['sent' => false, 'reason' => 'provider_error']);
        (new SendTicketDeliveryJob('sms', [
            'to' => '+10000000000', 'message' => 'x', 'delivery_event_id' => $event->id,
        ]))->handle($failing);
        $this->assertSame('failed', $event->fresh()->status);
        $this->assertNotNull($event->fresh()->error_message);

        $event->update(['status' => 'pending', 'attempt_count' => 1, 'error_message' => null]);
        $ok = \Mockery::mock(TicketDeliveryService::class);
        $ok->shouldReceive('send')->andReturn(['sent' => true]);
        (new SendTicketDeliveryJob('sms', [
            'to' => '+10000000000', 'message' => 'x', 'delivery_event_id' => $event->id,
        ]))->handle($ok);
        $this->assertSame('sent', $event->fresh()->status);
        $this->assertNotNull($event->fresh()->delivered_at);
    }

    public function test_retry_job_sweeps_due_failed_events(): void
    {
        Queue::fake();
        $seed = $this->seedEvent();
        $buyer = $this->makeUser();
        $ticket = $this->seedTicket($seed, $buyer);
        DeliveryEvent::create([
            'ticket_id' => $ticket->id, 'user_id' => $buyer->id,
            'event_id' => $ticket->event_id, 'order_id' => $ticket->order_id,
            'channel' => 'email', 'status' => 'failed',
            'ticket_reference' => $ticket->ticket_id, 'recipient' => $buyer->email,
            'subject' => 'Your ticket', 'body' => 'Ticket reference: ' . $ticket->ticket_id,
            'attempt_count' => 1, 'max_attempts' => 3,
            'next_retry_at' => now()->subMinute(),
        ]);

        (new RetryFailedDeliveryJob())->handle(app(TicketDeliveryService::class));
        Queue::assertPushed(SendTicketDeliveryJob::class, 1);
    }

    // ── Admin delivery ───────────────────────────────────────────────

    public function test_admin_delivery_endpoints_authz_and_flow(): void
    {
        Queue::fake();
        $seed = $this->seedEvent();
        $buyer = $this->makeUser();
        $admin = $this->makeUser('admin');
        $ticket = $this->seedTicket($seed, $buyer);
        $event = DeliveryEvent::create([
            'ticket_id' => $ticket->id, 'user_id' => $buyer->id,
            'event_id' => $ticket->event_id, 'order_id' => $ticket->order_id,
            'channel' => 'email', 'status' => 'failed',
            'ticket_reference' => $ticket->ticket_id, 'recipient' => $buyer->email,
            'subject' => 'Your ticket', 'body' => 'Ticket reference: ' . $ticket->ticket_id,
            'attempt_count' => 1, 'max_attempts' => 3,
            'next_retry_at' => now()->subMinute(),
        ]);

        $this->actingAs($buyer, 'sanctum')->getJson('/api/admin/delivery/events')->assertForbidden();
        $this->actingAs($buyer, 'sanctum')->getJson('/api/admin/delivery/stats')->assertForbidden();

        $list = $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/delivery/events?status=failed&channel=email')->assertOk();
        $this->assertSame(1, $list->json('meta.total'));
        $this->assertSame($event->id, $list->json('data.0.id'));

        $stats = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/delivery/stats')->assertOk();
        $this->assertSame(1, $stats->json('data.by_status.failed'));

        $detail = $this->actingAs($admin, 'sanctum')
            ->getJson("/api/admin/delivery/events/{$event->id}")->assertOk();
        $this->assertSame($ticket->id, $detail->json('data.ticket.id'));

        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/delivery/events/{$event->id}/retry")
            ->assertOk()->assertJsonPath('data.status', 'pending');
        Queue::assertPushed(SendTicketDeliveryJob::class);
        $this->assertTrue(AuditLog::where('action', 'admin_delivery_retry')
            ->where('target_id', (string) $event->id)->exists());

        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/delivery/events/{$event->id}/resend", ['channel' => 'email'])
            ->assertOk();
        $this->assertTrue(AuditLog::where('action', 'admin_delivery_resend')->exists());

        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/delivery/events/not-an-id')->assertNotFound();
    }

    // ── Purchase delivery records ────────────────────────────────────

    public function test_fulfilment_records_delivery_events_and_gates_email_by_preference(): void
    {
        $seed = $this->seedEvent();
        $buyer = $this->makeUser();
        $order = Order::create([
            'user_id' => $buyer->id, 'event_id' => $seed['event']->id,
            'total_amount' => 15000, 'currency' => 'NGN', 'status' => 'completed',
            'payment_gateway' => 'paystack', 'payment_intent_id' => 'pi_' . Str::uuid(),
        ]);
        $order->items()->create([
            'ticket_tier_id' => $seed['tier']->id, 'quantity' => 1, 'unit_price' => 15000,
            'inventory_reserved' => true,
        ]);

        app(OrderFulfilmentService::class)->fulfil($order);
        $ticket = Ticket::where('order_id', $order->id)->firstOrFail();
        $this->assertDatabaseHas('delivery_events', [
            'ticket_id' => $ticket->id, 'channel' => 'dashboard', 'status' => 'sent',
        ]);
        $this->assertDatabaseHas('delivery_events', [
            'ticket_id' => $ticket->id, 'channel' => 'email', 'status' => 'pending',
        ]);

        // Preference off: email event recorded as blocked, never pending.
        $buyer2 = $this->makeUser();
        DeliveryPreferences::create(['user_id' => $buyer2->id, 'email_ticket_updates' => false]);
        $order2 = Order::create([
            'user_id' => $buyer2->id, 'event_id' => $seed['event']->id,
            'total_amount' => 15000, 'currency' => 'NGN', 'status' => 'completed',
            'payment_gateway' => 'paystack', 'payment_intent_id' => 'pi_' . Str::uuid(),
        ]);
        $order2->items()->create([
            'ticket_tier_id' => $seed['tier']->id, 'quantity' => 1, 'unit_price' => 15000,
            'inventory_reserved' => true,
        ]);
        app(OrderFulfilmentService::class)->fulfil($order2);
        $ticket2 = Ticket::where('order_id', $order2->id)->firstOrFail();
        $this->assertDatabaseHas('delivery_events', [
            'ticket_id' => $ticket2->id, 'channel' => 'email', 'status' => 'blocked',
        ]);
        $this->assertDatabaseMissing('delivery_events', [
            'ticket_id' => $ticket2->id, 'channel' => 'email', 'status' => 'pending',
        ]);
    }
}

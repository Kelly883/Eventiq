<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Fraud\Models\FraudEvent;
use App\Models\Event;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Str;
use Tests\TestCase;

/** PRD steps 151-155 regression gaps. */
class Prd151To155HardeningTest extends TestCase
{
    use RefreshDatabase;

    private function user(string $role = 'attendee'): User
    {
        $user = User::factory()->create(['emailVerified' => true, 'role' => $role]);
        if ($role !== 'attendee') {
            $r = Role::firstOrCreate(['name' => $role], ['description' => $role]);
            $user->roles()->syncWithoutDetaching([$r->id]);
        }
        $user->organizer()->firstOrCreate([], ['displayName' => $user->name]);
        $user->paymentMethods()->create([
            'gateway' => 'paystack', 'gateway_payment_method_id' => 'pm_'.strtolower($user->id),
            'type' => 'card', 'is_default' => true, 'last_four' => '4242', 'brand' => 'visa',
        ]);

        return $user;
    }

    private function ticket(User $owner, string $status = 'valid'): Ticket
    {
        $event = Event::factory()->create([
            'organizer_id' => $owner->organizer->id, 'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(7), 'end_datetime' => now()->addDays(8),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published', 'quantity' => 100,
            'sold_count' => 1, 'price' => 5000,
        ]);
        $order = Order::create([
            'user_id' => $owner->id, 'event_id' => $event->id, 'total_amount' => 5000,
            'currency' => 'NGN', 'status' => 'completed', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_'.Str::uuid(), 'gateway_transaction_id' => 'tx_'.Str::uuid(),
        ]);

        return Ticket::factory()->create([
            'user_id' => $owner->id, 'event_id' => $event->id, 'ticket_tier_id' => $tier->id,
            'order_id' => $order->id, 'status' => $status, 'checked_in' => false,
            'attendee_name' => $owner->name, 'attendee_email' => $owner->email,
            'qr_code_data' => null, 'qr_code_generated_at' => null, 'qr_code_expires_at' => null,
        ]);
    }

    private function staffFor(Ticket $ticket): User
    {
        $staff = $this->user('venue_staff');
        $ticket->event->venueStaff()->attach($staff->id);

        return $staff;
    }

    public function test_151_fraud_held_ticket_qr_is_withheld_on_generate(): void
    {
        $owner = $this->user();
        $ticket = $this->ticket($owner);
        FraudEvent::factory()->create([
            'ticket_id' => $ticket->id, 'user_id' => $owner->id,
            'fraud_type' => 'duplicate_checkin', 'status' => 'auto_blocked',
        ]);

        $this->actingAs($owner, 'sanctum')
            ->postJson('/api/tickets/generate-qr', ['ticket_id' => $ticket->id])
            ->assertForbidden();
        $this->assertNull($ticket->fresh()->qr_code_data);
    }

    public function test_151_check_in_with_forged_qr_data_is_rejected(): void
    {
        $owner = $this->user();
        $ticket = $this->ticket($owner);
        $staff = $this->staffFor($ticket);

        $this->actingAs($staff, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/check-in", ['qr_code_data' => 'forged-payload'])
            ->assertStatus(422);
        $this->assertSame('valid', $ticket->fresh()->status);
    }

    public function test_151_void_refunded_ticket_does_not_double_restore_capacity(): void
    {
        $organizer = $this->user('organizer');
        $ticket = $this->ticket($organizer, 'refunded');

        $this->actingAs($organizer, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/void", ['reason' => 'late void'])
            ->assertStatus(422);
        $this->assertSame('refunded', $ticket->fresh()->status);
        $this->assertSame(1, (int) $ticket->ticketTier->fresh()->sold_count);
    }

    public function test_152_detect_duplicate_sees_checked_in_at_only_marker(): void
    {
        $owner = $this->user();
        $ticket = $this->ticket($owner);
        $ticket->updateQuietly(['checked_in_at' => now()->subHour(), 'checked_in_by' => $owner->id]);
        $staff = $this->staffFor($ticket);

        $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/detect-duplicate', [
                'event_id' => $ticket->event_id, 'ticket_id' => $ticket->id,
            ])
            ->assertOk()
            ->assertJsonPath('data.is_duplicate', true)
            ->assertJsonPath('data.previous_check_in_by', $owner->id);
    }

    public function test_152_offline_sync_requires_local_check_ins(): void
    {
        $owner = $this->user();
        $ticket = $this->ticket($owner);
        $staff = $this->staffFor($ticket);

        $this->actingAs($staff, 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', ['event_id' => $ticket->event_id])
            ->assertStatus(422);
    }

    public function test_153_email_template_detail_and_write_use_tiered_throttles(): void
    {
        $middleware = [];
        foreach (Route::getRoutes() as $route) {
            $middleware[$route->getName() ?? ''] = $route->gatherMiddleware();
            $key = implode(',', $route->methods()).' '.$route->uri();
            $middleware[$key] = $route->gatherMiddleware();
        }
        $this->assertContains('throttle:email-templates-write', $middleware['POST api/admin/email-templates'] ?? []);
        $this->assertContains('throttle:email-templates-detail', $middleware['GET,HEAD api/admin/email-templates/{template}'] ?? []);
        $this->assertContains('throttle:email-templates-list', $middleware['GET,HEAD api/admin/email-templates'] ?? []);
    }

    public function test_154_device_token_alias_is_throttled_and_send_test_caps_title(): void
    {
        $found = null;
        foreach (Route::getRoutes() as $route) {
            if ($route->uri() === 'api/device-tokens' && in_array('POST', $route->methods(), true)) {
                $found = $route->gatherMiddleware();
            }
        }
        $this->assertContains('throttle:push-device-token', $found ?? []);

        $admin = $this->user('admin');
        $target = $this->user();
        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/push-templates/send-test', [
                'user_id' => $target->id, 'title' => str_repeat('a', 66), 'body' => 'hi',
            ])
            ->assertStatus(422);
    }

    public function test_155_refund_idempotency_key_replay_is_scoped_to_owner_and_ticket(): void
    {
        $owner = $this->user();
        $ticket = $this->ticket($owner);
        $payload = [
            'ticket_id' => $ticket->id, 'reason' => 'personal_circumstances',
            'refund_method' => 'original_payment_method', 'idempotency_key' => 'shared-key-151155',
        ];
        $first = $this->actingAs($owner, 'sanctum')->postJson('/api/refunds/request', $payload);
        $first->assertCreated();

        // Same owner + ticket + key: replay returns the original.
        $this->actingAs($owner, 'sanctum')->postJson('/api/refunds/request', $payload)
            ->assertCreated()
            ->assertJsonPath('data.id', $first->json('data.id'));

        // Another user reusing the key must not receive the first
        // user's refund request.
        $other = $this->user();
        $otherTicket = $this->ticket($other);
        $this->actingAs($other, 'sanctum')->postJson('/api/refunds/request', [
            'ticket_id' => $otherTicket->id, 'reason' => 'personal_circumstances',
            'refund_method' => 'original_payment_method', 'idempotency_key' => 'shared-key-151155',
        ])->assertStatus(409)->assertJsonMissingPath('data.reference_number');
    }
}

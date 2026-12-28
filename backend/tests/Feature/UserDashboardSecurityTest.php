<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Ticket;
use App\Models\Event;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\RateLimiter;
use Tests\TestCase;

/**
 * User/attendee dashboard security audit regressions (2026-12-28):
 * SMS resend recipient owner-check, private-event cart probing,
 * QR withholding for non-usable tickets, refund internal fields.
 */
class UserDashboardSecurityTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        RateLimiter::for('delivery-resend', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        RateLimiter::for('cart-verify', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
    }

    private function makeUser(array $attrs = []): User
    {
        $user = User::factory()->create(array_merge(['emailVerified' => true], $attrs));
        $user->organizer()->firstOrCreate([], ['displayName' => $user->name ?? 'Test User']);

        return $user;
    }

    private function seedTicket(User $user, string $status = 'valid', bool $isPublic = true): Ticket
    {
        $organizer = $user->organizer()->first();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => $isPublic,
            'start_datetime' => now()->addDays(7),
            'end_datetime' => now()->addDays(7)->addHours(3),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id,
            'status' => 'published',
            'is_active' => true,
            'quantity' => 100,
            'sold_count' => 0,
            'price' => 10000,
        ]);

        return Ticket::factory()->create([
            'user_id' => $user->id,
            'event_id' => $event->id,
            'ticket_tier_id' => $tier->id,
            'status' => $status,
            'qr_code_data' => 'QR-SECRET-PAYLOAD',
            'attendee_email' => $user->email,
        ]);
    }

    public function test_sms_resend_to_arbitrary_number_is_refused(): void
    {
        $user = $this->makeUser(['phone' => '+2348012345678']);
        $ticket = $this->seedTicket($user);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/tickets/' . $ticket->id . '/resend-delivery', [
                'channel' => 'sms',
                'recipient' => '+2348099999999',
            ])
            ->assertStatus(400)
            ->assertJsonPath('reason', 'recipient_mismatch');
    }

    public function test_sms_resend_to_own_phone_is_allowed(): void
    {
        $user = $this->makeUser(['phone' => '+2348012345678']);
        $ticket = $this->seedTicket($user);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/tickets/' . $ticket->id . '/resend-delivery', [
                'channel' => 'sms',
                'recipient' => '+2348012345678',
            ])
            ->assertOk();
    }

    public function test_guest_cart_verify_cannot_probe_private_event_tier(): void
    {
        $owner = $this->makeUser();
        $ticket = $this->seedTicket($owner, 'valid', false);

        $response = $this->postJson('/api/cart/verify', [
            'items' => [['ticket_tier_id' => $ticket->ticket_tier_id, 'quantity' => 1]],
        ]);

        $response->assertStatus(422)
            ->assertJsonPath('valid', false)
            ->assertJsonPath('event_id', null)
            ->assertJsonMissingPath('items.0.name')
            ->assertJsonMissingPath('items.0.unit_price')
            ->assertJsonMissingPath('items.0.available');
    }

    public function test_qr_withheld_for_void_and_checked_in_tickets(): void
    {
        $user = $this->makeUser();
        $void = $this->seedTicket($user, 'void');
        $used = $this->seedTicket($user, 'valid');
        $used->forceFill(['checked_in' => true])->save();
        $ok = $this->seedTicket($user, 'valid');

        $this->assertNull($void->fresh()->qrPayloadForOwner());
        $this->assertNull($used->fresh()->qrPayloadForOwner());
        $this->assertSame('QR-SECRET-PAYLOAD', $ok->fresh()->qrPayloadForOwner());

        $rows = collect($this->actingAs($user, 'sanctum')
            ->getJson('/api/my-tickets?limit=10')->assertOk()->json('data'));
        $this->assertNull($rows->firstWhere('status', 'void')['qr_code_data']);
        $this->assertNull($rows->firstWhere('checked_in', true)['qr_code_data']);
        $this->assertSame('QR-SECRET-PAYLOAD', $rows->firstWhere('id', $ok->id)['qr_code_data']);
    }

    public function test_other_users_ticket_details_do_not_leak_qr(): void
    {
        $owner = $this->makeUser();
        $stranger = $this->makeUser();
        $ticket = $this->seedTicket($owner);

        $response = $this->actingAs($stranger, 'sanctum')
            ->getJson('/api/tickets/' . $ticket->id . '/details');

        $this->assertContains($response->status(), [403, 404]);
        $response->assertJsonMissing(['qr_code_data' => 'QR-SECRET-PAYLOAD']);
    }
}

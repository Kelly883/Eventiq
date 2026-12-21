<?php
namespace Tests\Feature;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Fraud\Models\FraudEvent;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;
/** PRD 288: QR/check-in lockdown. Validation 422; QR payload is
 *  AES+HMAC server-side (existing service), secret never returned. */
class SecurityStep288Test extends TestCase
{
    use RefreshDatabase;
    private User $owner; private User $other; private User $orgUser; private User $staff;
    private Event $event; private Ticket $ticket;
    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('public');
        $mk = function (string $role = 'attendee') {
            $u = User::factory()->create(['role' => $role, 'status' => 'active']);
            $u->roles()->attach(Role::firstOrCreate(['name' => $role], ['description' => $role]));
            return $u;
        };
        $this->owner = $mk(); $this->other = $mk(); $this->orgUser = $mk('organizer'); $this->staff = $mk('venue_staff');
        $org = Organizer::factory()->create(['user_id' => $this->orgUser->id]);
        $this->event = Event::factory()->create(['organizer_id' => $org->id, 'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(2), 'end_datetime' => now()->addDays(2)->addHours(4)]);
        $tier = TicketTier::factory()->create(['event_id' => $this->event->id, 'status' => 'published', 'is_active' => true, 'quantity' => 100, 'price' => 5000]);
        $order = Order::factory()->create(['user_id' => $this->owner->id, 'event_id' => $this->event->id, 'status' => 'completed']);
        $this->ticket = Ticket::factory()->create(['user_id' => $this->owner->id, 'order_id' => $order->id,
            'event_id' => $this->event->id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
            'attendee_email' => 'amina.owner@example.com', 'qr_code_generated_at' => null]);
        $this->event->venueStaff()->attach($this->staff->id);
    }
    public function test_auth_all_six(): void
    {
        $id = $this->ticket->id;
        $this->postJson('/api/tickets/generate-qr', ['ticket_id' => $id])->assertUnauthorized();
        $this->postJson('/api/tickets/verify-qr', ['qr_code_data' => 'x'])->assertUnauthorized();
        $this->postJson("/api/tickets/{$id}/check-in", [])->assertUnauthorized();
        $this->postJson("/api/tickets/{$id}/void", ['reason' => 'x'])->assertUnauthorized();
        $this->getJson('/api/venue/check-in/sync?event_id=' . $this->event->id)->assertUnauthorized();
        $this->getJson("/api/organizer/events/{$this->event->id}/check-in-analytics")->assertUnauthorized();
        $this->withHeader('Authorization', 'Bearer fake-288')->postJson('/api/tickets/generate-qr', ['ticket_id' => $id])->assertUnauthorized();
    }
    public function test_role_and_ownership_gates(): void
    {
        $id = $this->ticket->id;
        $this->actingAs($this->other, 'sanctum')->postJson('/api/tickets/generate-qr', ['ticket_id' => $id])->assertForbidden();
        $this->actingAs($this->owner, 'sanctum')->postJson('/api/tickets/generate-qr',
            ['ticket_id' => '00000000-0000-4000-8000-000000000000'])->assertNotFound();
        $this->actingAs($this->owner, 'sanctum')->postJson('/api/tickets/generate-qr', ['ticket_id' => 'junk'])->assertStatus(422);
        // Attendee cannot verify at venue, check in, void, sync, or view analytics.
        $a = $this->actingAs($this->owner, 'sanctum');
        $a->postJson('/api/venue/check-in/qr', ['encrypted_payload' => 'x'])->assertForbidden();
        $a->postJson("/api/tickets/{$id}/check-in", [])->assertForbidden();
        $a->postJson("/api/tickets/{$id}/void", ['reason' => 'x'])->assertForbidden();
        $a->getJson('/api/venue/check-in/sync?event_id=' . $this->event->id)->assertForbidden();
        $a->getJson("/api/organizer/events/{$this->event->id}/check-in-analytics")->assertForbidden();
        // Assigned staff can sync; unassigned staff cannot.
        $this->actingAs($this->staff, 'sanctum')->getJson('/api/venue/check-in/sync?event_id=' . $this->event->id)->assertOk();
        $stranger = User::factory()->create(['role' => 'venue_staff', 'status' => 'active']);
        $stranger->roles()->attach(Role::firstOrCreate(['name' => 'venue_staff'], ['description' => 'x']));
        $this->actingAs($stranger, 'sanctum')->getJson('/api/venue/check-in/sync?event_id=' . $this->event->id)->assertForbidden();
        $this->actingAs($this->orgUser, 'sanctum')->getJson("/api/organizer/events/{$this->event->id}/check-in-analytics")->assertOk();
    }
    public function test_organizer_mint_fraud_void_and_no_public_file(): void
    {
        $url = "/api/organizer/events/{$this->event->id}/tickets/{$this->ticket->id}/qr";
        $resp = $this->actingAs($this->orgUser, 'sanctum')->postJson($url)->assertOk();
        $this->assertStringNotContainsString((string) $this->owner->email, $resp->getContent());
        Storage::disk('public')->assertMissing("qr-codes/ticket_{$this->ticket->id}.png");
        $this->actingAs($this->other, 'sanctum')->postJson($url)->assertForbidden();
        FraudEvent::factory()->create(['user_id' => $this->owner->id, 'order_id' => $this->ticket->order_id, 'status' => 'auto_blocked']);
        $this->actingAs($this->orgUser, 'sanctum')->postJson($url)->assertForbidden()
            ->assertJsonPath('reason', 'fraud_flagged');
        $this->actingAs($this->owner, 'sanctum')->postJson('/api/tickets/generate-qr', ['ticket_id' => $this->ticket->id])
            ->assertForbidden();
    }
    public function test_payload_caps_and_void_validation(): void
    {
        $big = str_repeat('A', 8193);
        $this->actingAs($this->owner, 'sanctum')->postJson('/api/tickets/verify-qr', ['qr_code_data' => $big])->assertStatus(422);
        $this->actingAs($this->staff, 'sanctum')->postJson('/api/venue/check-in/qr', ['encrypted_payload' => $big])->assertStatus(422);
        $this->actingAs($this->staff, 'sanctum')->postJson('/api/venue/check-in/qr',
            ['encrypted_payload' => 'x', 'event_id' => ['a']])->assertStatus(422);
        $this->actingAs($this->staff, 'sanctum')->postJson("/api/tickets/{$this->ticket->id}/check-in",
            ['qr_code_data' => $big])->assertStatus(422);
        $o = $this->actingAs($this->orgUser, 'sanctum');
        $o->postJson("/api/tickets/{$this->ticket->id}/void", [])->assertStatus(422);
        $o->postJson("/api/tickets/{$this->ticket->id}/void", ['reason' => str_repeat('x', 501)])->assertStatus(422);
        $o->postJson("/api/tickets/{$this->ticket->id}/void", ['reason' => 'x', 'fraud_event_id' => 'junk'])->assertStatus(422);
        $this->actingAs($this->staff, 'sanctum')->getJson('/api/venue/check-in/sync?event_id[]=1')->assertStatus(422);
    }
    public function test_sync_masks_attendee_email(): void
    {
        $this->ticket->update(['status' => 'checked_in', 'checked_in' => true, 'checked_in_at' => now()]);
        $resp = $this->actingAs($this->staff, 'sanctum')
            ->getJson('/api/venue/check-in/sync?event_id=' . $this->event->id)->assertOk();
        $this->assertStringNotContainsString('amina.owner@example.com', $resp->getContent());
    }
    public function test_generate_rate_limit_10(): void
    {
        $u = $this->actingAs($this->other, 'sanctum');
        for ($i = 0; $i < 10; $i++) {
            $u->postJson('/api/tickets/generate-qr', ['ticket_id' => $this->ticket->id])->assertForbidden();
        }
        $u->postJson('/api/tickets/generate-qr', ['ticket_id' => $this->ticket->id])->assertStatus(429);
    }

    public function test_rapid_rescans_flag_fraud_and_secret_is_bcrypt(): void
    {
        // Minting stores only a bcrypt hash of the QR secret (step 288).
        $url = "/api/organizer/events/{$this->event->id}/tickets/{$this->ticket->id}/qr";
        $this->actingAs($this->orgUser, 'sanctum')->postJson($url)->assertOk();
        $secret = $this->ticket->fresh()->qr_code_secret;
        $this->assertNotEmpty($secret);
        $this->assertStringStartsWith('$2y$', $secret);
        $this->assertArrayNotHasKey('qr_code_secret', $this->ticket->fresh()->toArray());
        $this->assertArrayNotHasKey('qr_nonce', $this->ticket->fresh()->toArray());

        // Check in, then 3 rapid duplicate scans flag a fraud event.
        $checkIn = "/api/tickets/{$this->ticket->id}/check-in";
        $this->actingAs($this->staff, 'sanctum')->postJson($checkIn, [])->assertOk();
        for ($i = 0; $i < 3; $i++) {
            $this->actingAs($this->staff, 'sanctum')->postJson($checkIn, []);
        }
        $this->assertDatabaseHas('fraud_events', [
            'ticket_id' => $this->ticket->id,
            'fraud_type' => 'duplicate_ticket',
            'status' => 'pending',
        ]);
        $this->assertGreaterThanOrEqual(3, (int) $this->ticket->fresh()->qr_code_scanned_count);
    }
}

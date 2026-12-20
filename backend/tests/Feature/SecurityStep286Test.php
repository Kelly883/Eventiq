<?php
namespace Tests\Feature;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Fraud\Models\FraudEvent;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 286: delivery lockdown. Other-owner = 403 (PRD explicit),
 *  unknown id = 404, validation 422, recipients masked server-side. */
class SecurityStep286Test extends TestCase
{
    use RefreshDatabase;
    private User $owner; private User $other; private User $admin; private Ticket $ticket;
    protected function setUp(): void
    {
        parent::setUp();
        $mk = function (string $role = 'attendee') {
            $u = User::factory()->create(['role' => $role, 'status' => 'active']);
            if ($role === 'admin') {
                $u->roles()->attach(Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]));
            }
            return $u;
        };
        $this->owner = $mk(); $this->other = $mk(); $this->admin = $mk('admin');
        $orgUser = $mk('organizer');
        $org = Organizer::factory()->create(['user_id' => $orgUser->id]);
        $event = Event::factory()->create(['organizer_id' => $org->id, 'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(10), 'end_datetime' => now()->addDays(10)->addHours(4)]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'status' => 'published', 'is_active' => true, 'quantity' => 100, 'price' => 5000]);
        $order = Order::factory()->create(['user_id' => $this->owner->id, 'event_id' => $event->id, 'status' => 'completed']);
        $this->ticket = Ticket::factory()->create(['user_id' => $this->owner->id, 'order_id' => $order->id,
            'event_id' => $event->id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
            'attendee_email' => 'amina.owner@example.com', 'qr_code_data' => 'QR-SECRET-286']);
        DeliveryEvent::factory()->create(['ticket_id' => $this->ticket->id, 'user_id' => $this->owner->id,
            'event_id' => $event->id, 'channel' => 'email', 'status' => 'delivered', 'recipient' => 'amina.owner@example.com']);
    }
    public function test_auth_fake_token_and_ownership(): void
    {
        $id = $this->ticket->id;
        $this->getJson("/api/tickets/{$id}/delivery-status")->assertUnauthorized();
        $this->postJson("/api/tickets/{$id}/resend-delivery", [])->assertUnauthorized();
        $this->getJson('/api/admin/delivery/events')->assertUnauthorized();
        $this->actingAs($this->other, 'sanctum')->getJson("/api/tickets/{$id}/delivery-status")->assertForbidden();
        $this->actingAs($this->other, 'sanctum')->postJson("/api/tickets/{$id}/resend-delivery", ['channel' => 'email'])->assertForbidden();
        $this->actingAs($this->owner, 'sanctum')->getJson('/api/tickets/not-a-uuid/delivery-status')->assertNotFound();
        $this->actingAs($this->owner, 'sanctum')->getJson('/api/admin/delivery/events')->assertForbidden();
        $this->actingAs($this->admin, 'sanctum')->getJson('/api/admin/delivery/events')->assertOk();
        $this->withHeader('Authorization', 'Bearer fake-token-286')->getJson("/api/tickets/{$id}/delivery-status")->assertUnauthorized();
    }
    public function test_recipient_masked_everywhere(): void
    {
        $resp = $this->actingAs($this->owner, 'sanctum')->getJson("/api/tickets/{$this->ticket->id}/delivery-status")->assertOk();
        $this->assertStringNotContainsString('amina.owner@example.com', $resp->getContent());
        $resp->assertJsonPath('data.recipient_email', 'am•••@example.com');
        $admin = $this->actingAs($this->admin, 'sanctum')->getJson('/api/admin/delivery/events')->assertOk();
        $this->assertStringNotContainsString('amina.owner@example.com', $admin->getContent());
    }
    public function test_fraud_held_qr_withheld_and_resend_blocked(): void
    {
        FraudEvent::factory()->create(['user_id' => $this->owner->id, 'order_id' => $this->ticket->order_id, 'status' => 'auto_blocked']);
        $resp = $this->actingAs($this->owner, 'sanctum')->getJson("/api/tickets/{$this->ticket->id}/delivery-status")->assertOk();
        $this->assertStringNotContainsString('QR-SECRET-286', $resp->getContent());
        $resp->assertJsonPath('data.fraud_held', true)->assertJsonPath('data.qr_code_data', null);
        $this->actingAs($this->owner, 'sanctum')->postJson("/api/tickets/{$this->ticket->id}/resend-delivery", ['channel' => 'email'])
            ->assertForbidden()->assertJsonPath('reason', 'fraud_held');
    }
    public function test_validation_and_admin_rate_limit_20(): void
    {
        $this->actingAs($this->owner, 'sanctum')->postJson("/api/tickets/{$this->ticket->id}/resend-delivery", ['channel' => 'pigeon'])->assertStatus(422);
        $this->actingAs($this->admin, 'sanctum')->getJson('/api/admin/delivery/events?channel=pigeon')->assertStatus(422);
        $a = $this->actingAs($this->admin, 'sanctum');
        for ($i = 0; $i < 19; $i++) { $a->getJson('/api/admin/delivery/events')->assertOk(); }
        $a->getJson('/api/admin/delivery/events')->assertStatus(429);
    }
    public function test_resend_rate_limit_10(): void
    {
        $u = $this->actingAs($this->owner, 'sanctum');
        for ($i = 0; $i < 10; $i++) { $u->postJson("/api/tickets/{$this->ticket->id}/resend-delivery", ['channel' => 'pigeon'])->assertStatus(422); }
        $u->postJson("/api/tickets/{$this->ticket->id}/resend-delivery", ['channel' => 'pigeon'])->assertStatus(429);
    }
}

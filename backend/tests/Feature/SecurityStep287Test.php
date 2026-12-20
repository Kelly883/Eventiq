<?php
namespace Tests\Feature;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Fraud\Models\FraudEvent;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 287: dashboard/ticket lockdown. Other-owner details = 403
 *  (PRD explicit), validation 422 (400 only for malformed id shape). */
class SecurityStep287Test extends TestCase
{
    use RefreshDatabase;
    private User $owner; private User $other; private Ticket $mine; private Ticket $theirs;
    protected function setUp(): void
    {
        parent::setUp();
        $this->owner = User::factory()->create(['role' => 'attendee', 'status' => 'active']);
        $this->other = User::factory()->create(['role' => 'attendee', 'status' => 'active']);
        $orgUser = User::factory()->create(['role' => 'organizer', 'status' => 'active']);
        $org = Organizer::factory()->create(['user_id' => $orgUser->id]);
        $event = Event::factory()->create(['organizer_id' => $org->id, 'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(10), 'end_datetime' => now()->addDays(10)->addHours(4)]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'status' => 'published', 'is_active' => true, 'quantity' => 100, 'price' => 5000]);
        $mk = function (User $u, string $qr) use ($event, $tier) {
            $o = Order::factory()->create(['user_id' => $u->id, 'event_id' => $event->id, 'status' => 'completed']);
            return Ticket::factory()->create(['user_id' => $u->id, 'order_id' => $o->id, 'event_id' => $event->id,
                'ticket_tier_id' => $tier->id, 'status' => 'valid', 'qr_code_data' => $qr]);
        };
        $this->mine = $mk($this->owner, 'QR-MINE-287');
        $this->theirs = $mk($this->other, 'QR-THEIRS-287');
        DeliveryEvent::factory()->create(['ticket_id' => $this->mine->id, 'user_id' => $this->owner->id,
            'event_id' => $event->id, 'channel' => 'sms', 'status' => 'delivered', 'recipient' => '+2348012345678']);
    }
    public function test_auth_all_five_and_fake_token(): void
    {
        $this->getJson('/api/my-tickets')->assertUnauthorized();
        $this->getJson('/api/users/me/dashboard-overview')->assertUnauthorized();
        $this->getJson('/api/users/me/dashboard-preferences')->assertUnauthorized();
        $this->patchJson('/api/users/me/dashboard-preferences', [])->assertUnauthorized();
        $this->getJson("/api/tickets/{$this->mine->id}/details")->assertUnauthorized();
        $this->withHeader('Authorization', 'Bearer fake-287')->getJson('/api/my-tickets')->assertUnauthorized();
    }
    public function test_ownership_isolation(): void
    {
        $resp = $this->actingAs($this->owner, 'sanctum')->getJson('/api/my-tickets')->assertOk();
        $this->assertStringNotContainsString((string) $this->theirs->id, $resp->getContent());
        $this->assertStringNotContainsString('QR-THEIRS-287', $resp->getContent());
        // Smuggled user_id cannot widen the query.
        $resp2 = $this->actingAs($this->owner, 'sanctum')->getJson('/api/my-tickets?user_id=' . $this->other->id)->assertOk();
        $this->assertStringNotContainsString('QR-THEIRS-287', $resp2->getContent());
        $this->actingAs($this->owner, 'sanctum')->getJson("/api/tickets/{$this->theirs->id}/details")->assertForbidden();
        $this->actingAs($this->owner, 'sanctum')->getJson('/api/tickets/not-a-uuid/details')->assertStatus(400);
        $this->actingAs($this->owner, 'sanctum')->getJson('/api/tickets/00000000-0000-4000-8000-000000000000/details')->assertNotFound();
    }
    public function test_preferences_own_only_and_validation(): void
    {
        $this->actingAs($this->owner, 'sanctum')->patchJson('/api/users/me/dashboard-preferences',
            ['defaultTicketFilter' => 'past', 'showRecommendations' => false])->assertOk()
            ->assertJsonPath('data.defaultTicketFilter', 'past');
        // Other user unaffected.
        $this->actingAs($this->other, 'sanctum')->getJson('/api/users/me/dashboard-preferences')->assertOk()
            ->assertJsonPath('data.defaultTicketFilter', 'all');
        $u = $this->actingAs($this->owner, 'sanctum');
        $u->patchJson('/api/users/me/dashboard-preferences', ['user_id' => $this->other->id, 'defaultTicketFilter' => 'upcoming'])->assertStatus(422);
        $u->patchJson('/api/users/me/dashboard-preferences', ['defaultTicketFilter' => 'bogus'])->assertStatus(422);
        $u->patchJson('/api/users/me/dashboard-preferences', ['defaultDateRange' => 'bogus'])->assertStatus(422);
        $u->patchJson('/api/users/me/dashboard-preferences', ['showRecommendations' => 'yes-please'])->assertStatus(422);
        $u->patchJson('/api/users/me/dashboard-preferences', ['showRecommendations' => ['x']])->assertStatus(422);
    }
    public function test_my_tickets_validation(): void
    {
        $u = $this->actingAs($this->owner, 'sanctum');
        $u->getJson('/api/my-tickets?filter=invalid')->assertStatus(422);
        $u->getJson('/api/my-tickets?dateRange=invalid')->assertStatus(422);
        $u->getJson('/api/my-tickets?page=abc')->assertStatus(422);
        $u->getJson('/api/my-tickets?limit=0')->assertStatus(422);
        $u->getJson('/api/my-tickets?limit=101')->assertStatus(422);
        $u->getJson('/api/my-tickets?search=' . str_repeat('a', 101))->assertStatus(422);
        $u->getJson('/api/my-tickets?filter[]=all')->assertStatus(422);
    }
    public function test_fraud_held_qr_withheld_and_recipient_masked(): void
    {
        $resp = $this->actingAs($this->owner, 'sanctum')->getJson("/api/tickets/{$this->mine->id}/details")->assertOk();
        $this->assertStringNotContainsString('+2348012345678', $resp->getContent());
        FraudEvent::factory()->create(['user_id' => $this->owner->id, 'order_id' => $this->mine->order_id, 'status' => 'auto_blocked']);
        $held = $this->actingAs($this->owner, 'sanctum')->getJson("/api/tickets/{$this->mine->id}/details")->assertOk();
        $this->assertStringNotContainsString('QR-MINE-287', $held->getContent());
        $list = $this->actingAs($this->owner, 'sanctum')->getJson('/api/my-tickets')->assertOk();
        $this->assertStringNotContainsString('QR-MINE-287', $list->getContent());
    }
    public function test_rate_limits(): void
    {
        $u = $this->actingAs($this->owner, 'sanctum');
        for ($i = 0; $i < 20; $i++) { $u->getJson('/api/my-tickets')->assertOk(); }
        $u->getJson('/api/my-tickets')->assertStatus(429);
        $v = $this->actingAs($this->other, 'sanctum');
        for ($i = 0; $i < 10; $i++) { $v->patchJson('/api/users/me/dashboard-preferences', ['showActivityFeed' => true])->assertOk(); }
        $v->patchJson('/api/users/me/dashboard-preferences', ['showActivityFeed' => true])->assertStatus(429);
    }
}

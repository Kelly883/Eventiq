<?php
namespace Tests\Feature;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 289: check-in endpoints/client lockdown. Validation 422. */
class SecurityStep289Test extends TestCase
{
    use RefreshDatabase;
    private User $attendee; private User $staff; private User $stranger; private Event $event; private Ticket $ticket;
    protected function setUp(): void
    {
        parent::setUp();
        $mk = function (string $role = 'attendee') {
            $u = User::factory()->create(['role' => $role, 'status' => 'active']);
            $u->roles()->attach(Role::firstOrCreate(['name' => $role], ['description' => $role]));
            return $u;
        };
        $this->attendee = $mk(); $this->staff = $mk('venue_staff'); $this->stranger = $mk('venue_staff');
        $orgUser = $mk('organizer');
        $org = Organizer::factory()->create(['user_id' => $orgUser->id]);
        $this->event = Event::factory()->create(['organizer_id' => $org->id, 'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->subHour(), 'end_datetime' => now()->addHours(3)]);
        $tier = TicketTier::factory()->create(['event_id' => $this->event->id, 'status' => 'published', 'is_active' => true, 'quantity' => 100, 'price' => 5000]);
        $order = Order::factory()->create(['user_id' => $this->attendee->id, 'event_id' => $this->event->id, 'status' => 'completed']);
        $this->ticket = Ticket::factory()->create(['user_id' => $this->attendee->id, 'order_id' => $order->id,
            'event_id' => $this->event->id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
            'attendee_name' => 'Amina Owner', 'attendee_email' => 'amina.owner@example.com', 'qr_code_data' => 'QR-SECRET-289']);
        $this->event->venueStaff()->attach($this->staff->id);
    }
    public function test_auth_and_role_gates(): void
    {
        $e = $this->event->id;
        $this->getJson("/api/venue/check-in/search?event_id={$e}&query=Amina")->assertUnauthorized();
        $this->postJson('/api/venue/check-in/bulk', [])->assertUnauthorized();
        $this->getJson("/api/venue/check-in/stats/{$e}")->assertUnauthorized();
        $this->postJson('/api/venue/check-in/detect-duplicate', [])->assertUnauthorized();
        $this->postJson('/api/venue/check-in/offline-sync', [])->assertUnauthorized();
        $this->getJson("/api/venue/check-in/export/{$e}")->assertUnauthorized();
        $this->getJson('/api/venue/check-ins/export')->assertUnauthorized();
        $a = $this->actingAs($this->attendee, 'sanctum');
        $a->getJson("/api/venue/check-in/search?event_id={$e}&query=Amina")->assertForbidden();
        $a->postJson('/api/venue/check-in/bulk', ['event_id' => $e, 'ticket_ids' => []])->assertForbidden();
        $a->getJson('/api/venue/check-ins/search?q=Amina')->assertForbidden();
        $a->getJson('/api/venue/check-ins/export')->assertForbidden();
        // Unassigned staff: event-scoped surfaces denied / empty scope.
        $s = $this->actingAs($this->stranger, 'sanctum');
        $s->postJson('/api/venue/check-in/bulk', ['event_id' => $e, 'ticket_ids' => [(string) $this->ticket->id]])->assertForbidden();
        $resp = $s->getJson('/api/venue/check-ins/search?q=Amina&event_id=' . $e)->assertOk();
        $this->assertStringNotContainsString('QR-SECRET-289', $resp->getContent());
        $this->assertSame(0, $resp->json('total'));
    }
    public function test_search_bounded_and_no_qr_or_raw_email(): void
    {
        $resp = $this->actingAs($this->staff, 'sanctum')
            ->getJson('/api/venue/check-ins/search?q=Amina&event_id=' . $this->event->id)->assertOk();
        $this->assertStringNotContainsString('QR-SECRET-289', $resp->getContent());
        $this->assertStringNotContainsString('amina.owner@example.com', $resp->getContent());
        $this->actingAs($this->staff, 'sanctum')
            ->getJson("/api/venue/check-in/search?event_id={$this->event->id}&query=Amina&limit=11")->assertStatus(422);
        $this->actingAs($this->staff, 'sanctum')->getJson('/api/venue/check-ins?event_id[]=1')->assertStatus(422);
        $this->actingAs($this->staff, 'sanctum')->getJson('/api/venue/check-ins/stats?event_id[]=1')->assertStatus(422);
        $this->actingAs($this->staff, 'sanctum')->getJson('/api/venue/check-ins/export?format=xml')->assertStatus(422);
    }
    public function test_bulk_cap_idempotent_and_detect_validation(): void
    {
        $e = $this->event->id;
        $s = $this->actingAs($this->staff, 'sanctum');
        $s->postJson('/api/venue/check-in/bulk', ['event_id' => $e,
            'ticket_ids' => array_fill(0, 101, (string) $this->ticket->id)])->assertStatus(422);
        $s->postJson('/api/venue/check-in/bulk', ['event_id' => $e, 'ticket_ids' => [(string) $this->ticket->id]])
            ->assertOk()->assertJsonPath('data.success_count', 1);
        // Idempotent: second bulk succeeds as duplicate, no double count.
        $s->postJson('/api/venue/check-in/bulk', ['event_id' => $e, 'ticket_ids' => [(string) $this->ticket->id]])
            ->assertOk()->assertJsonPath('data.success_count', 1);
        $this->assertSame(1, Ticket::where('id', $this->ticket->id)->where('status', 'checked_in')->count());
        // Missing event_id is 422, never 500 (duplicate-key regression).
        $s->postJson('/api/venue/check-in/detect-duplicate', ['ticket_id' => (string) $this->ticket->id])->assertStatus(422);
        $s->postJson('/api/venue/check-in/detect-duplicate', ['event_id' => $e, 'ticket_id' => (string) $this->ticket->id])
            ->assertOk()->assertJsonPath('data.is_duplicate', true);
    }
    public function test_offline_sync_conflict_server_wins(): void
    {
        $e = $this->event->id;
        $s = $this->actingAs($this->staff, 'sanctum');
        $payload = ['event_id' => $e, 'local_check_ins' => [[
            'ticket_id' => (string) $this->ticket->id,
            'checked_in_at' => now()->subMinutes(5)->toIso8601String(), 'scan_id' => 'scan-289-a']]];
        $s->postJson('/api/venue/check-in/offline-sync', $payload)->assertOk()
            ->assertJsonPath('data.synced', 1);
        // Replay same scan: idempotent synced.
        $s->postJson('/api/venue/check-in/offline-sync', $payload)->assertOk()
            ->assertJsonPath('data.synced', 1);
        // Different scan for same ticket: conflict with server time.
        $payload['local_check_ins'][0]['scan_id'] = 'scan-289-b';
        $resp = $s->postJson('/api/venue/check-in/offline-sync', $payload)->assertOk();
        $this->assertSame('conflict', $resp->json('data.results.0.status'));
        $this->assertNotNull($resp->json('data.results.0.server_checked_in_at'));
        $s->postJson('/api/venue/check-in/offline-sync', ['event_id' => $e,
            'local_check_ins' => array_fill(0, 501, ['ticket_id' => 'x', 'checked_in_at' => now()->toIso8601String()])])
            ->assertStatus(422);
    }
    public function test_export_rate_limit_5(): void
    {
        $s = $this->actingAs($this->staff, 'sanctum');
        for ($i = 0; $i < 5; $i++) { $s->getJson('/api/venue/check-ins/export?format=json')->assertOk(); }
        $s->getJson('/api/venue/check-ins/export?format=json')->assertStatus(429);
    }
}

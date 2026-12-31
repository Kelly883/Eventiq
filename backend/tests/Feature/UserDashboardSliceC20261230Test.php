<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Models\Event;
use App\Models\Favorite;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Slice C: money/ticket totals + ticket time mismatch.
 *
 * The event page renders event times in the event's own timezone;
 * dashboard / my-tickets / favorites payloads carried no timezone at
 * all, so those surfaces rendered the viewer's-zone conversion and
 * one event showed two different times. Every attendee payload now
 * carries the event timezone, favorites carry the effective (charged)
 * tier price, and ticket details carry tier price/currency so list
 * and detail agree.
 */
class UserDashboardSliceC20261230Test extends TestCase
{
    use RefreshDatabase;

    private function seedTicketWithTimezone(User $user): Ticket
    {
        $organizer = $user->organizer ?? $user->organizer()->create(['displayName' => $user->name ?? 'Test User']);

        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(7)->toDateTimeString(),
            'end_datetime' => now()->addDays(7)->addHours(5)->toDateTimeString(),
        ]);
        // timezone is not mass-assignable on Event; set it as the
        // organizer flow / seeders do, directly on the row.
        DB::table('events')->where('id', $event->id)->update(['timezone' => 'Africa/Lagos']);

        $tier = TicketTier::factory()->create([
            'event_id' => $event->id,
            'status' => 'published',
            'is_visible' => true,
            'quantity' => 100,
            'sold_count' => 0,
            'price' => 15000.00,
            'currency' => 'NGN',
            'early_bird_price' => 10000.00,
            'early_bird_end_date' => now()->addDays(2),
        ]);

        $order = Order::create([
            'user_id' => $user->id,
            'event_id' => $event->id,
            'total_amount' => 10000.00,
            'currency' => 'NGN',
            'status' => 'completed',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_' . (string) Str::uuid(),
        ]);

        return Ticket::factory()->create([
            'user_id' => $user->id,
            'event_id' => $event->id,
            'ticket_tier_id' => $tier->id,
            'order_id' => $order->id,
            'status' => 'valid',
        ]);
    }

    public function test_my_tickets_and_overview_carry_event_timezone(): void
    {
        $user = User::factory()->create(['emailVerified' => true]);
        $ticket = $this->seedTicketWithTimezone($user);

        $list = $this->actingAs($user, 'sanctum')->getJson('/api/my-tickets');
        $list->assertOk()
            ->assertJsonPath('data.0.event_timezone', 'Africa/Lagos')
            ->assertJsonPath('grouped_by_event.0.event_timezone', 'Africa/Lagos');

        Cache::forget('dashboard-overview:' . $user->id);
        $overview = $this->actingAs($user, 'sanctum')->getJson('/api/users/me/dashboard-overview');
        $overview->assertOk()
            ->assertJsonPath('data.upcoming_events.0.timezone', 'Africa/Lagos')
            ->assertJsonPath('data.nextUpcomingEvent.timezone', 'Africa/Lagos');

        $details = $this->actingAs($user, 'sanctum')
            ->getJson('/api/tickets/' . $ticket->id . '/details');
        $details->assertOk()
            ->assertJsonPath('data.event_timezone', 'Africa/Lagos')
            ->assertJsonPath('data.event.timezone', 'Africa/Lagos')
            ->assertJsonPath('data.tier_currency', 'NGN');
        $this->assertEquals(15000.00, (float) $details->json('data.tier_price'));
    }

    public function test_favorites_carry_timezone_and_effective_price(): void
    {
        $user = User::factory()->create(['emailVerified' => true]);
        $ticket = $this->seedTicketWithTimezone($user);
        Favorite::create(['user_id' => $user->id, 'event_id' => $ticket->event_id]);

        $response = $this->actingAs($user, 'sanctum')->getJson('/api/favorites');
        $response->assertOk()
            ->assertJsonPath('data.0.event.timezone', 'Africa/Lagos');
        // Early bird is what checkout charges; base price alone made
        // favorites disagree with the event page "from" price.
        $this->assertEquals(10000.00, (float) $response->json('data.0.event.ticket_tiers.0.effective_price'));
        $this->assertEquals(15000.00, (float) $response->json('data.0.event.ticket_tiers.0.price'));
    }
}

<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Models\Event;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * PRD steps 336-340 testing gaps (backend side). The endpoint suites
 * for these flows are already extensive (CalendarEndpointsTest,
 * Checkout*Test, DeliveryEndpointsTest, MyTicketsDashboardTest,
 * VenueCheckInEndpointsTest); this file only pins prompt items those
 * suites assert separately or not at all:
 *  - 336: day-detail endpoint respects the category filter
 *  - 337: non-owner order and nonexistent order are indistinguishable
 *         (anti-enumeration 404, kept over the PRD's 403; gateways are
 *         Paystack/Flutterwave, no Stripe)
 *  - 338: admin delivery endpoints reject unauthenticated requests
 *  - 339: my-tickets search and upcoming/past filter compose
 *  - 340: check-in export rejects an unsupported format with 422
 */
class Testing336To340GapsTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['discovery', 'my-tickets', 'venue-check-in-export'] as $bucket) {
            RateLimiter::for($bucket, fn () => Limit::perMinute(9999));
        }
    }

    private function makeUser(string $role = 'attendee'): User
    {
        Role::firstOrCreate(['name' => $role], ['description' => $role]);
        $user = User::factory()->create(['emailVerified' => true, 'role' => $role]);
        $user->organizer()->firstOrCreate([], ['displayName' => $user->name ?? 'Test User']);
        if ($role === 'venue_staff') {
            $staffRole = Role::firstOrCreate(
                ['name' => 'venue_staff'],
                ['description' => 'Venue Staff', 'isSystemRole' => true]
            );
            if (! $user->roles()->where('name', 'venue_staff')->exists()) {
                $user->roles()->attach($staffRole);
            }
        }

        return $user;
    }

    private function seedTicket(User $user, ?string $start = null, ?string $end = null): Ticket
    {
        $organizer = $user->organizer ?? $user->organizer()->create(['displayName' => $user->name ?? 'Test User']);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => $start ?? now()->addDays(7)->toDateTimeString(),
            'end_datetime' => $end ?? now()->addDays(8)->toDateTimeString(),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id,
            'status' => 'published',
            'quantity' => 100,
            'sold_count' => 0,
            'price' => 15000.00,
        ]);
        $order = Order::create([
            'user_id' => $user->id,
            'event_id' => $event->id,
            'total_amount' => 15000.00,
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

    public function test_336_calendar_day_detail_respects_category_filter(): void
    {
        $today = now()->toDateString();
        $music = Event::factory()->create([
            'status' => 'published', 'category' => 'music', 'start_datetime' => now(),
        ]);
        Event::factory()->create([
            'status' => 'published', 'category' => 'sports', 'start_datetime' => now(),
        ]);

        $response = $this->getJson("/api/events/public/calendar/day/{$today}?category=music");

        $response->assertOk();
        $ids = collect($response->json('data.events.data'))->pluck('id');
        $this->assertTrue($ids->contains($music->id));
        $this->assertCount(1, $ids);
    }

    public function test_337_other_users_order_indistinguishable_from_nonexistent(): void
    {
        $owner = $this->makeUser();
        $other = $this->makeUser();
        $ticket = $this->seedTicket($owner);
        $orderId = $ticket->order_id;

        $foreign = $this->actingAs($other, 'sanctum')->getJson("/api/orders/{$orderId}");
        $missing = $this->actingAs($other, 'sanctum')->getJson('/api/orders/' . Str::uuid());

        $foreign->assertNotFound();
        $missing->assertNotFound();
        // Neither response leaks order existence or owner details.
        $this->assertStringNotContainsString($owner->email, $foreign->getContent());
        $this->assertStringNotContainsString((string) $orderId, $foreign->getContent());
    }

    public function test_338_admin_delivery_endpoints_require_authentication(): void
    {
        $this->getJson('/api/admin/delivery/events')->assertUnauthorized();
        $this->getJson('/api/admin/delivery/stats')->assertUnauthorized();
        $this->postJson('/api/admin/delivery/events/1/retry')->assertUnauthorized();
    }

    public function test_339_my_tickets_search_and_upcoming_filter_compose(): void
    {
        $user = $this->makeUser();
        $upcomingMatch = $this->seedTicket($user, now()->addDays(7)->toDateTimeString());
        $upcomingMatch->event->update(['title' => 'Lagos Jazz Night']);
        $pastMatch = $this->seedTicket(
            $user,
            now()->subDays(7)->toDateTimeString(),
            now()->subDays(6)->toDateTimeString()
        );
        $pastMatch->event->update(['title' => 'Lagos Jazz Archive']);
        $upcomingOther = $this->seedTicket($user, now()->addDays(9)->toDateTimeString());
        $upcomingOther->event->update(['title' => 'Abuja Tech Fest']);

        $response = $this->actingAs($user, 'sanctum')
            ->getJson('/api/my-tickets?filter=upcoming&search=' . urlencode('Lagos Jazz'));

        $response->assertOk();
        $ids = collect($response->json('data'))->pluck('id')->toArray();
        $this->assertContains($upcomingMatch->id, $ids);
        $this->assertNotContains($pastMatch->id, $ids);
        $this->assertNotContains($upcomingOther->id, $ids);
    }

    public function test_340_check_in_export_rejects_unsupported_format(): void
    {
        $owner = $this->makeUser();
        $ticket = $this->seedTicket($owner);
        $staff = $this->makeUser('venue_staff');
        $ticket->event->venueStaff()->attach($staff->id);

        $this->actingAs($staff, 'sanctum')
            ->getJson('/api/venue/check-in/export/' . $ticket->event_id . '?format=xml')
            ->assertUnprocessable();
    }
}

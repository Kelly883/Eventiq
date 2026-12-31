<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Http\Requests\StoreEventRequest;
use App\Mail\OrganizerContactMessage;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Permission;
use App\Models\Role;
use App\Models\Session;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Batch B FAIL-OPEN remediation backend: step 191 permission catalog,
 * step 192 organizer follow/contact + event filters, step 193
 * description sanitization, step 197 detailed analytics tabs.
 */
class BatchBFailOpenRemediationTest extends TestCase
{
    use RefreshDatabase;

    private function bearerFor(User $user): array
    {
        $plainToken = 'test_token_'.Str::random(32);
        Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plainToken),
            'expiresAt' => now()->addDays(7),
            'lastActivityAt' => now(),
        ]);

        return ['Authorization' => 'Bearer '.$plainToken];
    }

    private function makeOrganizer(array $attrs = []): array
    {
        $user = User::factory()->create(['role' => 'organizer']);
        $organizer = Organizer::factory()->create(array_merge([
            'user_id' => $user->id,
            'userId' => $user->id,
            'isPublic' => true,
        ], $attrs));

        return [$user, $organizer];
    }

    public function test_my_permissions_includes_full_catalog_with_granted_flags(): void
    {
        $user = User::factory()->create(['role' => 'attendee']);
        $granted = Permission::create(['name' => 'events.create', 'group' => 'events']);
        Permission::create(['name' => 'admin.users', 'group' => 'admin']);
        $user->permissions()->attach($granted->id);

        $response = $this->withHeaders($this->bearerFor($user))
            ->getJson('/api/users/me/permissions')
            ->assertOk();

        $catalog = collect($response->json('data.availablePermissions'));
        $this->assertSame(true, $catalog->firstWhere('name', 'events.create')['granted']);
        $this->assertSame(false, $catalog->firstWhere('name', 'admin.users')['granted']);
        $this->assertSame(1, $response->json('data.permissionCount'));
    }

    public function test_follow_unfollow_idempotent_and_owner_cannot_follow_self(): void
    {
        [, $organizer] = $this->makeOrganizer();
        $fan = User::factory()->create(['role' => 'attendee']);

        $this->postJson("/api/organizers/{$organizer->id}/follow")->assertUnauthorized();

        $this->withHeaders($this->bearerFor($fan))
            ->postJson("/api/organizers/{$organizer->id}/follow")
            ->assertOk()
            ->assertJsonPath('data.isFollowing', true)
            ->assertJsonPath('data.followerCount', 1);
        // Idempotent: second follow does not double-count.
        $this->withHeaders($this->bearerFor($fan))
            ->postJson("/api/organizers/{$organizer->id}/follow")
            ->assertOk()
            ->assertJsonPath('data.followerCount', 1);

        // Headers persist in the test client, so this is still the fan.
        $this->getJson("/api/organizers/{$organizer->id}")
            ->assertOk()
            ->assertJsonPath('data.followerCount', 1)
            ->assertJsonPath('data.isFollowing', true);

        $this->withHeaders($this->bearerFor($fan))
            ->deleteJson("/api/organizers/{$organizer->id}/follow")
            ->assertOk()
            ->assertJsonPath('data.isFollowing', false)
            ->assertJsonPath('data.followerCount', 0);
    }

    public function test_owner_cannot_follow_own_profile(): void
    {
        [$owner, $organizer] = $this->makeOrganizer();

        $this->withHeaders($this->bearerFor($owner))
            ->postJson("/api/organizers/{$organizer->id}/follow")
            ->assertStatus(422);
    }

    public function test_contact_organizer_queues_mail_without_exposing_address(): void
    {
        Mail::fake();
        [$owner, $organizer] = $this->makeOrganizer(['email' => 'organizer-secret@example.com']);
        $sender = User::factory()->create(['role' => 'attendee']);

        $this->postJson("/api/organizers/{$organizer->id}/contact", [
            'subject' => 'Question', 'message' => 'Is parking available?',
        ])->assertUnauthorized();

        $this->withHeaders($this->bearerFor($sender))
            ->postJson("/api/organizers/{$organizer->id}/contact", [
                'subject' => 'Question', 'message' => 'Is parking available?',
            ])
            ->assertOk()
            ->assertJsonMissing(['email' => 'organizer-secret@example.com']);

        // Audit #53: the unverified profile email must never
        // receive contact mail; it goes to the account email.
        Mail::assertQueued(OrganizerContactMessage::class, function ($mail) use ($sender, $owner) {
            return $mail->hasTo($owner->email)
                && ! $mail->hasTo('organizer-secret@example.com')
                && $mail->senderEmail === $sender->email;
        });
    }

    public function test_public_organizer_events_category_and_date_filters(): void
    {
        [, $organizer] = $this->makeOrganizer();
        Event::factory()->create([
            'organizer_id' => $organizer->id, 'title' => 'Music Soon',
            'status' => 'published', 'category' => 'Music',
            'start_datetime' => now()->addDays(5),
        ]);
        Event::factory()->create([
            'organizer_id' => $organizer->id, 'title' => 'Tech Later',
            'status' => 'published', 'category' => 'Tech',
            'start_datetime' => now()->addDays(40),
        ]);

        $this->getJson("/api/organizers/{$organizer->id}/events?status=upcoming&category=music")
            ->assertOk()->assertJsonPath('total', 1)
            ->assertJsonPath('events.0.title', 'Music Soon');

        $from = now()->addDays(30)->toDateString();
        $this->getJson("/api/organizers/{$organizer->id}/events?status=upcoming&from={$from}")
            ->assertOk()->assertJsonPath('total', 1)
            ->assertJsonPath('events.0.title', 'Tech Later');
    }

    public function test_event_description_html_is_sanitized_server_side(): void
    {
        $request = StoreEventRequest::create('/api/organizer/events', 'POST', [
            'description' => '<p onclick="x()">Hi</p><script>alert(1)</script>',
        ]);
        $method = new \ReflectionMethod($request, 'prepareForValidation');
        $method->setAccessible(true);
        $method->invoke($request);

        $clean = $request->input('description');
        $this->assertStringNotContainsString('script', $clean);
        $this->assertStringNotContainsString('onclick', $clean);
        $this->assertStringContainsString('Hi', $clean);
    }

    public function test_detailed_analytics_tabs_from_real_orders(): void
    {
        $role = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        $organizerUser = User::factory()->create(['role' => 'organizer', 'role_id' => $role->id]);
        $organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published', 'capacity' => 100,
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'name' => 'General', 'price' => 50,
            'currency' => 'NGN', 'quantity' => 100, 'sold_count' => 2,
        ]);
        $buyer = User::factory()->create();
        $order = Order::factory()->create([
            'event_id' => $event->id, 'user_id' => $buyer->id,
            'status' => 'completed', 'currency' => 'NGN',
            'total_amount' => 100, 'payment_gateway' => 'paystack',
        ]);
        OrderItem::create([
            'order_id' => $order->id, 'ticket_tier_id' => $tier->id,
            'quantity' => 2, 'unit_price' => 50,
        ]);
        Order::factory()->create([
            'event_id' => $event->id, 'status' => 'pending',
            'currency' => 'NGN', 'total_amount' => 50,
        ]);

        $token = $organizerUser->createToken('test')->plainTextToken;
        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson("/api/organizer/events/{$event->id}/analytics/detailed")
            ->assertOk();

        $tabs = $response->json('data.tabs');
        $this->assertSame(2, $tabs['transactions_total']);
        $this->assertSame(2, $tabs['funnel'][0]['count']); // placed
        $this->assertSame(1, $tabs['funnel'][1]['count']); // paid
        $this->assertSame(1, $tabs['cohorts']['buyers']);
        $this->assertSame(1, $tabs['cohorts']['first_time_buyers']);
        $pricing = collect($tabs['pricing'])->firstWhere('name', 'General');
        $this->assertSame(2, $pricing['tickets_sold']);
        $this->assertEqualsWithDelta(0.02, $pricing['sell_through'], 0.0001);
    }
}

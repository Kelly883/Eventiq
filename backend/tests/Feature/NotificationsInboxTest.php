<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Notifications\Models\InboxNotification;
use App\Features\Notifications\Services\InboxNotificationService;
use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

class NotificationsInboxTest extends TestCase
{
    use RefreshDatabase;

    private function makeUser(string $role = 'attendee'): User
    {
        $roleModel = Role::firstOrCreate(['name' => $role], ['description' => $role]);
        $user = User::factory()->create(['role' => $role, 'role_id' => $roleModel->id]);
        $user->roles()->syncWithoutDetaching([$roleModel->id]);

        return $user->fresh();
    }

    private function notify(User $user, array $overrides = []): ?InboxNotification
    {
        return app(InboxNotificationService::class)->notify(
            $user->id,
            $overrides['type'] ?? 'order_confirmation',
            $overrides['title'] ?? 'Order confirmed',
            $overrides['body'] ?? 'Body',
            $overrides['data'] ?? ['url' => '/my-tickets'],
            dedupeKey: $overrides['dedupe'] ?? null,
            category: $overrides['category'] ?? 'ticket_updates',
            push: false,
        );
    }

    public function test_inbox_list_unread_count_mark_read_and_read_all(): void
    {
        $user = $this->makeUser();
        $other = $this->makeUser();
        $a = $this->notify($user, ['title' => 'First']);
        $b = $this->notify($user, ['title' => 'Second']);
        $theirs = $this->notify($other, ['title' => 'Theirs']);

        $this->actingAs($user, 'sanctum')->getJson('/api/notifications')
            ->assertOk()->assertJsonCount(2, 'data')
            ->assertJsonPath('meta.unread_count', 2)
            ->assertJsonPath('data.0.title', 'Second');

        $this->actingAs($user, 'sanctum')->getJson('/api/notifications/unread-count')
            ->assertOk()->assertJsonPath('data.unread_count', 2);

        // Other user's / fake ids are 404.
        $this->actingAs($user, 'sanctum')->patchJson("/api/notifications/{$theirs->id}/read")->assertNotFound();
        $this->actingAs($user, 'sanctum')->patchJson('/api/notifications/not-a-uuid/read')->assertNotFound();
        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/notifications/00000000-0000-4000-8000-000000000000/read')->assertNotFound();

        $this->actingAs($user, 'sanctum')->patchJson("/api/notifications/{$a->id}/read")
            ->assertOk()->assertJsonPath('data.id', $a->id);
        $this->assertNotNull($a->fresh()->read_at);

        $this->actingAs($user, 'sanctum')->getJson('/api/notifications?unread_only=1')
            ->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('data.0.id', $b->id);

        $this->actingAs($user, 'sanctum')->postJson('/api/notifications/read-all')
            ->assertOk()->assertJsonPath('data.unread_count', 0);
        $this->actingAs($user, 'sanctum')->getJson('/api/notifications/unread-count')
            ->assertJsonPath('data.unread_count', 0);
        // Other user untouched.
        $this->assertNull($theirs->fresh()->read_at);
    }

    public function test_pagination_and_deep_link_allowlist(): void
    {
        $user = $this->makeUser();
        for ($i = 0; $i < 5; $i++) {
            $this->notify($user, ['title' => "N{$i}"]);
        }
        $this->actingAs($user, 'sanctum')->getJson('/api/notifications?per_page=2&page=3')
            ->assertOk()->assertJsonCount(1, 'data')->assertJsonPath('meta.total', 5);

        $evil = $this->notify($user, ['data' => ['url' => 'https://evil.example/phish']]);
        $this->assertArrayNotHasKey('url', $evil->data ?? []);
        $protoRelative = $this->notify($user, ['data' => ['url' => '//evil.example']]);
        $this->assertArrayNotHasKey('url', $protoRelative->data ?? []);
        $internal = $this->notify($user, ['data' => ['url' => '/events/42']]);
        $this->assertSame('/events/42', $internal->data['url']);
    }

    public function test_dedupe_and_preference_gating(): void
    {
        $user = $this->makeUser();
        $first = $this->notify($user, ['dedupe' => 'order_confirmation:x']);
        $second = $this->notify($user, ['dedupe' => 'order_confirmation:x']);
        $this->assertSame($first->id, $second->id);
        $this->assertDatabaseCount('notifications', 1);

        // Email off only: inbox still created, email gated.
        $prefs = DeliveryPreferences::firstOrCreateForUser($user->id);
        $prefs->forceFill(['email_ticket_updates' => false])->save();
        $this->assertNotNull($this->notify($user, ['dedupe' => 'order_confirmation:y']));
        $this->assertFalse(app(InboxNotificationService::class)->emailAllowed($user->id, 'ticket_updates'));

        // Both channels off: category fully opted out, no inbox row.
        $prefs->forceFill(['push_order_confirmation' => false])->save();
        $this->assertNull($this->notify($user, ['dedupe' => 'order_confirmation:z']));
    }

    public function test_master_switch_trap_enabling_category_reenables_master(): void
    {
        $user = $this->makeUser();
        $prefs = DeliveryPreferences::firstOrCreateForUser($user->id);
        $prefs->forceFill([
            'push_notifications_enabled' => false,
            'push_order_confirmation' => false,
        ])->save();

        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/users/me/notification-preferences', ['push_ticket_updates' => true])
            ->assertOk()->assertJsonPath('data.push_ticket_updates', true);

        $prefs->refresh();
        $this->assertTrue((bool) $prefs->push_notifications_enabled);
        $this->assertTrue($prefs->isNotificationTypeEnabled('order_confirmation'));
    }

    public function test_order_completion_and_checkin_write_inbox_once(): void
    {
        $organizer = $this->makeUser('organizer');
        $attendee = $this->makeUser();
        $org = $organizer->organizer()->firstOrCreate([], ['displayName' => 'Org']);
        $event = Event::factory()->create([
            'organizer_id' => $org->id, 'status' => 'published',
            'start_datetime' => now()->addDay(), 'end_datetime' => now()->addDay()->addHours(2),
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'status' => 'published']);
        $order = Order::create([
            'user_id' => $attendee->id, 'event_id' => $event->id,
            'status' => 'pending', 'total_amount' => 1000,
        ]);
        $order->update(['status' => 'completed']);
        $order->update(['status' => 'completed']);

        $this->assertSame(1, InboxNotification::where('user_id', $attendee->id)
            ->where('type', 'order_confirmation')->count());

        $ticket = Ticket::create([
            'order_id' => $order->id, 'event_id' => $event->id, 'ticket_tier_id' => $tier->id,
            'user_id' => $attendee->id, 'ticket_id' => 'TKT-INBOX', 'status' => 'valid',
            'tier' => 'General', 'attendee_name' => 'A', 'attendee_email' => $attendee->email,
        ]);
        $ticket->update(['checked_in' => true, 'status' => 'checked_in', 'checked_in_at' => now()]);
        $ticket->update(['checked_in' => true]);

        $this->assertSame(1, InboxNotification::where('user_id', $attendee->id)
            ->where('type', 'check_in_confirmation')->count());
    }

    public function test_event_reminder_command_is_idempotent(): void
    {
        $organizer = $this->makeUser('organizer');
        $attendee = $this->makeUser();
        $org = $organizer->organizer()->firstOrCreate([], ['displayName' => 'Org']);
        $event = Event::factory()->create([
            'organizer_id' => $org->id, 'status' => 'published',
            'start_datetime' => now()->addHours(5), 'end_datetime' => now()->addHours(8),
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'status' => 'published']);
        $order = Order::create(['user_id' => $attendee->id, 'event_id' => $event->id, 'status' => 'completed', 'total_amount' => 100]);
        Ticket::create([
            'order_id' => $order->id, 'event_id' => $event->id, 'ticket_tier_id' => $tier->id,
            'user_id' => $attendee->id, 'ticket_id' => 'TKT-REM', 'status' => 'valid',
            'tier' => 'General', 'attendee_name' => 'A', 'attendee_email' => $attendee->email,
        ]);

        $this->artisan('notifications:event-reminders', ['--hours' => 24])->assertSuccessful();
        $this->artisan('notifications:event-reminders', ['--hours' => 24])->assertSuccessful();

        $this->assertSame(1, InboxNotification::where('user_id', $attendee->id)
            ->where('type', 'event_reminder')->count());
    }

    public function test_push_token_unregister_and_logout_only_remove_current_device(): void
    {
        $user = $this->makeUser();
        foreach (['token-device-a', 'token-device-b'] as $token) {
            PushNotificationDevice::create([
                'user_id' => $user->id, 'token' => $token,
                'provider' => 'fcm', 'device_type' => 'web',
            ]);
        }

        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/users/me/push-tokens', ['token' => 'token-device-a'])
            ->assertNoContent();
        $this->assertSame(1, PushNotificationDevice::where('user_id', $user->id)->count());

        // Logout without a device token must not kill remaining devices.
        $this->actingAs($user, 'sanctum')->postJson('/api/auth/logout')->assertOk();
        $this->assertSame(1, PushNotificationDevice::where('user_id', $user->id)->count());

        // Logout with the token removes only that device.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/auth/logout', ['push_token' => 'token-device-b'])->assertOk();
        $this->assertSame(0, PushNotificationDevice::where('user_id', $user->id)->count());
    }

    public function test_payment_confirmation_email_gated_but_inbox_created(): void
    {
        Mail::fake();
        $organizer = $this->makeUser('organizer');
        $attendee = $this->makeUser();
        $org = $organizer->organizer()->firstOrCreate([], ['displayName' => 'Org']);
        $event = Event::factory()->create([
            'organizer_id' => $org->id, 'status' => 'published',
            'start_datetime' => now()->addDay(), 'end_datetime' => now()->addDay()->addHours(2),
        ]);
        $prefs = DeliveryPreferences::firstOrCreateForUser($attendee->id);
        $prefs->forceFill(['email_ticket_updates' => false])->save();

        $order = Order::create([
            'user_id' => $attendee->id, 'event_id' => $event->id,
            'status' => 'completed', 'total_amount' => 1000,
        ]);

        (new \App\Features\Payment\Jobs\SendPaymentConfirmationJob($order->id))
            ->handle(app(\App\Services\TicketDeliveryService::class));

        $this->assertSame(1, InboxNotification::where('user_id', $attendee->id)
            ->where('type', 'order_confirmation')->count());
        Mail::assertNothingSent();
    }
}

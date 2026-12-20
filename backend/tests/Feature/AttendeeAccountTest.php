<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Models\Event;
use App\Models\Favorite;
use App\Models\Organizer;
use App\Models\Session;
use App\Models\TicketTier;
use App\Models\User;
use App\Notifications\EmailChangeVerification;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

class AttendeeAccountTest extends TestCase
{
    use RefreshDatabase;

    private function makeUser(array $attrs = []): User
    {
        $user = User::factory()->make(array_merge([
            'passwordHash' => Hash::make('password123'),
        ], $attrs));
        $user->forceFill(['role' => 'attendee'])->save();

        return $user->fresh();
    }

    /** @return array{0: Session, 1: string} session + plain bearer token */
    private function makeSession(User $user, array $attrs = []): array
    {
        $plain = Str::random(64);
        $session = Session::create(array_merge([
            'userId' => $user->id,
            'token' => hash('sha256', $plain),
            'expiresAt' => now()->addDays(7),
            'lastActivityAt' => now(),
            'createdAt' => now(),
        ], $attrs));

        return [$session, $plain];
    }

    public function test_profile_get_and_allowlist_update(): void
    {
        $user = $this->makeUser(['name' => 'Ada', 'email' => 'ada@example.com']);

        $this->actingAs($user, 'sanctum')->getJson('/api/users/me/profile')
            ->assertOk()
            ->assertJsonPath('data.name', 'Ada')
            ->assertJsonPath('data.email', 'ada@example.com')
            ->assertJsonPath('data.roles.0', 'attendee')
            ->assertJsonStructure(['data' => ['id', 'name', 'email', 'phone', 'avatar_url', 'email_verified_at', 'created_at', 'roles']]);

        // Privileged fields in the payload are ignored, never applied.
        $this->actingAs($user, 'sanctum')->patchJson('/api/users/me/profile', [
            'name' => 'Ada Lovelace',
            'phone' => '+234 800 000 0000',
            'role' => 'admin',
            'status' => 'active',
            'email' => 'evil@example.com',
            'commissionRate' => 0,
        ])->assertOk()
            ->assertJsonPath('data.name', 'Ada Lovelace')
            ->assertJsonPath('data.phone', '+234 800 000 0000')
            ->assertJsonPath('data.email', 'ada@example.com');

        $user->refresh();
        $this->assertSame('attendee', $user->role);
        $this->assertSame('ada@example.com', $user->email);
    }

    public function test_profile_requires_auth_and_is_own_only(): void
    {
        $this->getJson('/api/users/me/profile')->assertUnauthorized();
        $a = $this->makeUser(['name' => 'A']);
        $b = $this->makeUser(['name' => 'B']);
        $this->actingAs($a, 'sanctum')->getJson('/api/users/me/profile')
            ->assertJsonPath('data.id', $a->id);
        $this->actingAs($b, 'sanctum')->patchJson('/api/users/me/profile', ['name' => 'B2'])->assertOk();
        $this->assertSame('A', $a->fresh()->name);
    }

    public function test_avatar_upload(): void
    {
        Storage::fake('public');
        config(['filesystems.disks.s3.key' => null, 'filesystems.disks.s3.bucket' => null]);
        $user = $this->makeUser();

        $this->actingAs($user, 'sanctum')->postJson('/api/users/me/avatar', [
            'avatar' => UploadedFile::fake()->image('me.jpg', 100, 100),
        ])->assertOk()->assertJsonPath('data.id', $user->id);

        $this->assertNotEmpty($user->fresh()->avatar_url);

        $this->actingAs($user, 'sanctum')->postJson('/api/users/me/avatar', [
            'avatar' => UploadedFile::fake()->create('x.txt', 10, 'text/plain'),
        ])->assertUnprocessable();
    }

    public function test_email_change_verify_flow(): void
    {
        Notification::fake();
        $user = $this->makeUser(['email' => 'old@example.com']);
        $this->makeUser(['email' => 'taken@example.com']);

        // Wrong password and taken email are rejected.
        $this->actingAs($user, 'sanctum')->postJson('/api/users/me/email/change', [
            'email' => 'new@example.com', 'password' => 'wrong-password',
        ])->assertUnprocessable();
        $this->actingAs($user, 'sanctum')->postJson('/api/users/me/email/change', [
            'email' => 'taken@example.com', 'password' => 'password123',
        ])->assertUnprocessable();

        $this->actingAs($user, 'sanctum')->postJson('/api/users/me/email/change', [
            'email' => 'new@example.com', 'password' => 'password123',
        ])->assertOk()->assertJsonStructure(['message']);

        // Pending email is NOT applied until verified; token stored hashed.
        $user->refresh();
        $this->assertSame('old@example.com', $user->email);
        $this->assertSame('new@example.com', $user->pending_email);
        $this->assertNotEmpty($user->pending_email_token_hash);

        $plainToken = null;
        Notification::assertSentOnDemand(EmailChangeVerification::class,
            function ($notification, $channels, $notifiable) use (&$plainToken) {
                $plainToken = $notification->token;

                return $notifiable->routes['mail'] === 'new@example.com';
            });
        $this->assertNotSame($plainToken, $user->pending_email_token_hash);

        $this->actingAs($user, 'sanctum')->postJson('/api/users/me/email/verify', [
            'token' => 'not-the-token',
        ])->assertUnprocessable();

        $this->actingAs($user, 'sanctum')->postJson('/api/users/me/email/verify', [
            'token' => $plainToken,
        ])->assertOk()->assertJsonPath('data.email', 'new@example.com');

        $user->refresh();
        $this->assertSame('new@example.com', $user->email);
        $this->assertNotNull($user->email_verified_at);
        $this->assertNull($user->pending_email);

        // Single-use: replaying the token fails.
        $this->actingAs($user, 'sanctum')->postJson('/api/users/me/email/verify', [
            'token' => $plainToken,
        ])->assertUnprocessable();
    }

    public function test_password_change_revokes_other_sessions_keeps_current(): void
    {
        $user = $this->makeUser();
        [$current, $plain] = $this->makeSession($user);
        [$other] = $this->makeSession($user);

        $this->withToken($plain)->postJson('/api/users/me/password', [
            'current_password' => 'wrong',
            'password' => 'newpassword123',
            'password_confirmation' => 'newpassword123',
        ])->assertUnprocessable();

        $this->withToken($plain)->postJson('/api/users/me/password', [
            'current_password' => 'password123',
            'password' => 'newpassword123',
            'password_confirmation' => 'newpassword123',
        ])->assertOk();

        $this->assertNull($current->fresh()->revokedAt);
        $this->assertNotNull($other->fresh()->revokedAt);
        $this->assertTrue(Hash::check('newpassword123', $user->fresh()->passwordHash));

        // Current token still authenticates after the change.
        $this->withToken($plain)->getJson('/api/users/me/profile')->assertOk();
    }

    public function test_sessions_list_and_revoke_idor(): void
    {
        $user = $this->makeUser();
        $stranger = $this->makeUser();
        [$mine, $plain] = $this->makeSession($user, ['device_name' => 'Phone', 'ip_address' => '127.0.0.1']);
        [$theirs] = $this->makeSession($stranger);

        $response = $this->withToken($plain)->getJson('/api/users/me/sessions')->assertOk();
        $data = $response->json('data');
        $this->assertCount(1, $data);
        $this->assertSame($mine->id, $data[0]['id']);
        $this->assertTrue($data[0]['is_current']);
        $this->assertSame('Phone', $data[0]['device_name']);
        $this->assertStringNotContainsString($plain, $response->getContent());
        $this->assertStringNotContainsString(hash('sha256', $plain), $response->getContent());

        // Other user's session and non-UUID ids are 404.
        $this->withToken($plain)->deleteJson('/api/users/me/sessions/' . $theirs->id)->assertNotFound();
        $this->withToken($plain)->deleteJson('/api/users/me/sessions/not-a-uuid')->assertNotFound();
        $this->assertNull($theirs->fresh()->revokedAt);

        // Deleting the current session is allowed (= logout).
        $this->withToken($plain)->deleteJson('/api/users/me/sessions/' . $mine->id)->assertOk();
        $this->assertNotNull($mine->fresh()->revokedAt);
    }

    public function test_orders_own_only_with_contract_shape(): void
    {
        $user = $this->makeUser();
        $other = $this->makeUser();
        $event = Event::factory()->create(['start_datetime' => now()->addDays(3), 'end_datetime' => now()->addDays(3)->addHours(2)]);
        $order = Order::factory()->create([
            'user_id' => $user->id, 'event_id' => $event->id,
            'status' => 'completed', 'total_amount' => 5000, 'currency' => 'NGN',
        ]);
        Ticket::factory()->count(2)->create([
            'user_id' => $user->id, 'event_id' => $event->id, 'order_id' => $order->id, 'status' => 'valid',
        ]);
        Order::factory()->create(['user_id' => $other->id]);

        $response = $this->actingAs($user, 'sanctum')
            ->getJson('/api/users/me/orders?page=1&per_page=10')->assertOk();
        $response->assertJsonPath('meta.total', 1)
            ->assertJsonPath('data.0.id', $order->id)
            ->assertJsonPath('data.0.ticket_count', 2)
            ->assertJsonPath('data.0.event.id', $event->id)
            ->assertJsonStructure(['data' => [['id', 'reference', 'event' => ['id', 'title', 'starts_at'], 'total', 'currency', 'status', 'ticket_count', 'created_at']], 'meta' => ['current_page', 'last_page', 'per_page', 'total']]);
    }

    public function test_export_contains_no_secrets(): void
    {
        $user = $this->makeUser(['email' => 'exp@example.com']);
        $order = Order::factory()->create(['user_id' => $user->id]);
        Ticket::factory()->create([
            'user_id' => $user->id, 'order_id' => $order->id,
            'qr_code_secret' => 'super-secret-qr-value',
        ]);
        PaymentMethod::factory()->create([
            'user_id' => $user->id,
            'gateway_payment_method_id' => 'gw-secret-id',
        ]);

        $response = $this->actingAs($user, 'sanctum')->getJson('/api/users/me/export')->assertOk();
        $response->assertJsonStructure(['profile', 'orders', 'tickets', 'favorites', 'preferences']);
        $body = $response->getContent();
        foreach (['super-secret-qr-value', 'gw-secret-id', 'passwordHash', 'authorization_token', $user->passwordHash] as $secret) {
            $this->assertStringNotContainsString($secret, $body);
        }
    }

    public function test_notification_preferences_persist_canonical_snake_case(): void
    {
        $user = $this->makeUser();

        $this->actingAs($user, 'sanctum')->getJson('/api/users/me/notification-preferences')
            ->assertOk()
            ->assertJsonPath('data.email_ticket_updates', true)
            ->assertJsonPath('data.email_marketing', false)
            ->assertJsonPath('data.push_notifications_enabled', true)
            ->assertJsonPath('data.push_ticket_updates', true)
            ->assertJsonPath('data.push_event_reminders', true)
            ->assertJsonPath('data.push_checkin_alerts', true)
            ->assertJsonPath('data.push_marketing', false);

        $this->actingAs($user, 'sanctum')->patchJson('/api/users/me/notification-preferences', [
            'email_ticket_updates' => false,
            'email_marketing' => true,
            'push_event_reminders' => false,
            'push_marketing' => true,
        ])->assertOk()
            ->assertJsonPath('data.email_ticket_updates', false)
            ->assertJsonPath('data.email_event_reminders', true)
            ->assertJsonPath('data.email_marketing', true)
            ->assertJsonPath('data.push_ticket_updates', true)
            ->assertJsonPath('data.push_event_reminders', false)
            ->assertJsonPath('data.push_marketing', true);

        // Persisted (fresh read), including the mapped push columns.
        $this->actingAs($user, 'sanctum')->getJson('/api/users/me/notification-preferences')
            ->assertJsonPath('data.push_event_reminders', false)
            ->assertJsonPath('data.email_marketing', true);
        $this->assertDatabaseHas('delivery_preferences', [
            'user_id' => $user->id,
            'email_marketing' => true,
            'push_event_reminder' => false,
            'push_promotional_offers' => true,
        ]);

        // PRD 208 master switch + check-in alerts persist; explicit
        // master=false wins even alongside an enabled category.
        $this->actingAs($user, 'sanctum')->patchJson('/api/users/me/notification-preferences', [
            'push_notifications_enabled' => false,
            'push_checkin_alerts' => false,
        ])->assertOk()
            ->assertJsonPath('data.push_notifications_enabled', false)
            ->assertJsonPath('data.push_checkin_alerts', false);
        $this->actingAs($user, 'sanctum')->patchJson('/api/users/me/notification-preferences', [
            'push_notifications_enabled' => false,
            'push_ticket_updates' => true,
        ])->assertOk()->assertJsonPath('data.push_notifications_enabled', false);
        $this->assertDatabaseHas('delivery_preferences', [
            'user_id' => $user->id,
            'push_notifications_enabled' => false,
            'push_checkin_alert' => false,
        ]);
    }

    public function test_favorites_minimized_and_published_public_only(): void
    {
        $user = $this->makeUser();
        $organizer = Organizer::factory()->create([
            'email' => 'org-secret@example.com',
            'phone' => '+2349999999999',
            'commissionRate' => 12.5,
            'verificationStatus' => 'verified',
            'paymentDefault' => 'paystack',
            'isPublic' => true,
        ]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published', 'is_public' => true,
        ]);
        TicketTier::factory()->create(['event_id' => $event->id, 'status' => 'published', 'is_visible' => true, 'name' => 'Regular']);
        TicketTier::factory()->create(['event_id' => $event->id, 'status' => 'draft', 'is_visible' => true, 'name' => 'DraftTier']);

        $draft = Event::factory()->create(['status' => 'draft', 'is_public' => true]);
        $private = Event::factory()->create(['status' => 'published', 'is_public' => false]);
        $deleted = Event::factory()->create(['status' => 'published', 'is_public' => true]);
        $deleted->delete();

        foreach ([$draft, $private, $deleted] as $bad) {
            $this->actingAs($user, 'sanctum')->postJson('/api/favorites', ['event_id' => $bad->id])
                ->assertNotFound();
        }
        // Fake UUID event id: 404/422, never 500.
        $this->actingAs($user, 'sanctum')->postJson('/api/favorites', ['event_id' => (string) Str::uuid()])
            ->assertStatus(422);
        $this->actingAs($user, 'sanctum')->deleteJson('/api/favorites/' . Str::uuid())->assertNotFound();
        $this->actingAs($user, 'sanctum')->getJson('/api/favorites/' . Str::uuid() . '/check')->assertNotFound();

        $this->actingAs($user, 'sanctum')->postJson('/api/favorites', ['event_id' => $event->id])->assertCreated();
        // A favorite pointing at a now-draft event disappears from the list.
        Favorite::create(['user_id' => $user->id, 'event_id' => $draft->id]);

        $response = $this->actingAs($user, 'sanctum')->getJson('/api/favorites')->assertOk();
        $response->assertJsonPath('meta.total', 1)
            ->assertJsonPath('data.0.event.id', $event->id)
            ->assertJsonPath('data.0.event.ticket_tiers.0.name', 'Regular');
        $body = $response->getContent();
        foreach (['org-secret@example.com', '+2349999999999', 'commissionRate', 'verificationStatus', 'paymentDefault', 'DraftTier'] as $leak) {
            $this->assertStringNotContainsString($leak, $body);
        }
    }

    public function test_payment_method_resource_hides_gateway_id_and_fake_uuid_404(): void
    {
        $user = $this->makeUser();
        $method = PaymentMethod::factory()->create([
            'user_id' => $user->id,
            'gateway_payment_method_id' => 'gw-chargeable-id',
        ]);

        $response = $this->actingAs($user, 'sanctum')->getJson('/api/user/payment-methods')->assertOk();
        $this->assertStringNotContainsString('gw-chargeable-id', $response->getContent());
        $this->assertStringNotContainsString('gatewayPaymentMethodId', $response->getContent());

        $this->actingAs($user, 'sanctum')->getJson('/api/user/payment-methods/not-a-uuid')->assertNotFound();
        $this->actingAs($user, 'sanctum')->deleteJson('/api/user/payment-methods/not-a-uuid')->assertNotFound();
        $this->actingAs($user, 'sanctum')->postJson('/api/user/payment-methods/not-a-uuid/set-default')->assertNotFound();
        $this->actingAs($user, 'sanctum')->getJson('/api/user/payment-methods/' . $method->id)->assertOk();
    }

    public function test_dashboard_overview_excludes_void_refunded_cancelled_and_lists_upcoming(): void
    {
        $user = $this->makeUser();
        $event = Event::factory()->create([
            'start_datetime' => now()->addDays(5), 'end_datetime' => now()->addDays(5)->addHours(3),
            'venue_name' => 'Hall A',
        ]);
        Ticket::factory()->create(['user_id' => $user->id, 'event_id' => $event->id, 'status' => 'valid']);
        Ticket::factory()->create(['user_id' => $user->id, 'event_id' => $event->id, 'status' => 'void']);
        // Refunded in the real flow: status void + refund_status refunded;
        // also cover refund_status alone so counts never include it.
        Ticket::factory()->create(['user_id' => $user->id, 'event_id' => $event->id, 'status' => 'void', 'refund_status' => 'refunded']);
        Ticket::factory()->create(['user_id' => $user->id, 'event_id' => $event->id, 'status' => 'valid', 'refund_status' => 'fully_refunded']);

        $response = $this->actingAs($user, 'sanctum')
            ->getJson('/api/users/me/dashboard-overview')->assertOk();
        $response->assertJsonPath('data.totalTickets', 1)
            ->assertJsonPath('data.upcomingTickets', 1)
            ->assertJsonPath('data.upcoming_events.0.id', $event->id)
            ->assertJsonPath('data.upcoming_events.0.venue_name', 'Hall A')
            ->assertJsonPath('data.upcoming_events.0.ticket_count', 1);
    }

    public function test_deletion_anonymizes_preserves_orders_and_revokes_sessions(): void
    {
        $user = $this->makeUser(['name' => 'Real Name', 'email' => 'real@example.com']);
        [$session] = $this->makeSession($user);
        $order = Order::factory()->create([
            'user_id' => $user->id, 'status' => 'completed', 'total_amount' => 7500,
            'billing_name' => 'Real Name', 'billing_email' => 'real@example.com',
        ]);
        $ticket = Ticket::factory()->create([
            'user_id' => $user->id, 'order_id' => $order->id,
            'attendee_name' => 'Real Name', 'attendee_email' => 'real@example.com',
        ]);
        $event = Event::factory()->create(['status' => 'published', 'is_public' => true]);
        Favorite::create(['user_id' => $user->id, 'event_id' => $event->id]);

        $this->actingAs($user, 'sanctum')->deleteJson('/api/users/me', ['password' => 'wrong'])
            ->assertUnprocessable();

        $this->actingAs($user, 'sanctum')->deleteJson('/api/users/me', ['password' => 'password123'])
            ->assertOk()->assertJsonStructure(['message']);

        $user->refresh();
        $this->assertSame('Deleted user', $user->name);
        $this->assertStringEndsWith('@deleted.invalid', $user->email);
        $this->assertNull($user->phone);
        $this->assertSame('deleted', $user->status);
        $this->assertNotNull($session->fresh()->revokedAt);
        $this->assertSame(0, Favorite::where('user_id', $user->id)->count());

        // Financial records preserved, PII anonymized.
        $order->refresh();
        $this->assertSame('7500.00', (string) $order->total_amount);
        $this->assertSame('Deleted user', $order->billing_name);
        $this->assertStringEndsWith('@deleted.invalid', $order->billing_email);
        $ticket->refresh();
        $this->assertSame('Deleted user', $ticket->attendee_name);
    }

    public function test_deletion_blocked_for_organizer_with_upcoming_events_or_active_payouts(): void
    {
        $user = $this->makeUser();
        $organizer = Organizer::factory()->create(['user_id' => $user->id, 'userId' => $user->id]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addDays(10), 'end_datetime' => now()->addDays(10)->addHours(2),
        ]);

        $this->actingAs($user, 'sanctum')->deleteJson('/api/users/me', ['password' => 'password123'])
            ->assertStatus(422);
        $this->assertNotSame('deleted', $user->fresh()->status);

        $event->delete();
        $payout = Payout::factory()->create([
            'organizer_id' => $organizer->id, 'status' => PayoutStatus::Processing,
        ]);
        $this->actingAs($user, 'sanctum')->deleteJson('/api/users/me', ['password' => 'password123'])
            ->assertStatus(422);

        $payout->forceFill(['status' => PayoutStatus::Completed])->save();
        $this->actingAs($user, 'sanctum')->deleteJson('/api/users/me', ['password' => 'password123'])
            ->assertOk();
        $this->assertSame('deleted', $user->fresh()->status);
    }
}

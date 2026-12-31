<?php

namespace Tests\Feature;

use App\Features\admin\Models\AdminSettings;
use App\Features\admin\Support\AdminApprovalService;
use App\Features\admin\Support\EventCancellationService;
use App\Features\Checkout\Models\Ticket;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Services\PushNotificationService;
use App\Features\Refunds\Models\RefundRequest;
use App\Features\Refunds\Services\RefundService;
use App\Models\AdminApprovalRequest;
use App\Models\Event;
use App\Models\NewsletterSubscriber;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use App\Support\TierImageUrl;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

/** Regression tests for security-audit findings #61-75. */
class SecurityAudit6175Test extends TestCase
{
    use RefreshDatabase;

    private function user(string $role = 'attendee', array $attrs = []): User
    {
        $r = Role::firstOrCreate(['name' => $role], ['description' => $role]);
        $user = User::factory()->create(array_merge(['role' => $role, 'role_id' => $r->id], $attrs));
        $user->roles()->syncWithoutDetaching([$r->id]);

        return $user;
    }

    public function test_61_device_cap_evicts_oldest(): void
    {
        $user = $this->user();
        $svc = new PushNotificationService(null);
        for ($i = 0; $i < 12; $i++) {
            $svc->registerDevice((string) $user->id, 'token-'.str_pad((string) $i, 24, 'x'), 'fcm', 'web');
            // Distinct last_used_at so LRU order is deterministic.
            PushNotificationDevice::where('user_id', $user->id)
                ->whereNull('deleted_at')
                ->orderByDesc('created_at')->first()
                ->forceFill(['last_used_at' => now()->addMinutes($i)])->save();
        }
        $this->assertSame(10, PushNotificationDevice::where('user_id', $user->id)->count());
        $result = $svc->sendToUser((string) $user->id, 't', 'b');
        $this->assertSame(10, $result['total_devices']);
    }

    public function test_62_offline_sync_after_window_rejected(): void
    {
        $organizerUser = $this->user('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->subDays(10), 'end_datetime' => now()->subDays(10)->addHours(2),
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);
        $ticket = Ticket::factory()->create([
            'event_id' => $event->id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
        ]);
        $resp = $this->actingAs($organizerUser, 'sanctum')
            ->postJson('/api/venue/check-in/offline-sync', [
                'event_id' => $event->id,
                'local_check_ins' => [[
                    'ticket_id' => (string) $ticket->id,
                    'checked_in_at' => now()->subDays(10)->addHour()->toDateTimeString(),
                ]],
            ]);
        $resp->assertOk();
        $this->assertStringContainsString('expired', json_encode($resp->json()));
        $this->assertSame('valid', $ticket->fresh()->status);
    }

    public function test_63_admin_refund_avg_and_71_page_cap(): void
    {
        $admin = $this->user('admin');
        RefundRequest::factory()->create([
            'status' => 'completed',
            'created_at' => now()->subDays(4), 'completed_at' => now()->subDays(2),
        ]);
        $this->actingAs($admin, 'sanctum')->getJson('/api/admin/refunds')
            ->assertOk()->assertJsonPath('summary.avg_processing_days', 2);
        $this->getJson('/api/events?page=1001')->assertStatus(422);
    }

    public function test_64_guest_token_not_accepted_from_query(): void
    {
        $caller = $this->user();
        $ticket = Ticket::factory()->create(['user_id' => null, 'attendee_email' => 'g@example.com']);
        $refund = RefundRequest::factory()->create([
            'ticket_id' => $ticket->id, 'guest_email' => 'g@example.com',
        ]);
        $refund->forceFill(['user_id' => null])->save();
        $token = app(\App\Features\Refunds\Services\GuestRefundTokenService::class)
            ->issue((string) $refund->ticket_id, 'g@example.com');
        // Query-string token is ignored -> not authorized as guest.
        $this->actingAs($caller, 'sanctum')
            ->getJson("/api/refunds/status/{$refund->id}?guest_token=".urlencode($token))
            ->assertStatus(404);
        // Header token works.
        $this->actingAs($caller, 'sanctum')
            ->getJson("/api/refunds/status/{$refund->id}", ['X-Guest-Refund-Token' => $token])
            ->assertOk();
    }

    public function test_65_guest_own_refund_retry_and_reject_barred(): void
    {
        $admin = $this->user('admin', ['email' => 'admin@example.com']);
        $failed = RefundRequest::factory()->create([
            'status' => 'failed', 'user_id' => null, 'guest_email' => 'Admin@Example.com',
            'processing_attempts' => 0,
        ]);
        $pending = RefundRequest::factory()->create([
            'status' => 'pending', 'user_id' => null, 'guest_email' => 'admin@example.com',
        ]);
        foreach (['retry', 'reject'] as $verb) {
            try {
                $verb === 'retry'
                    ? app(RefundService::class)->retryProcessing((string) $failed->id, (string) $admin->id)
                    : app(RefundService::class)->reject((string) $pending->id, (string) $admin->id, 'no');
                $this->fail("{$verb} of own guest refund was not barred");
            } catch (\RuntimeException $e) {
                $this->assertSame(403, $e->getCode());
            }
        }
    }

    public function test_66_alerts_offset_cap(): void
    {
        $admin = $this->user('admin');
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/dashboard/alerts?offset=10001')->assertStatus(422);
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/dashboard/alerts?offset=0')->assertOk();
    }

    public function test_67_68_approval_dedupe_and_stale_setting(): void
    {
        $a = $this->user('admin');
        $b = $this->user('admin');
        $setting = AdminSettings::firstOrNew(['setting_key' => 'payments.platform_commission_percentage']);
        $setting->forceFill([
            'setting_value' => 10, 'value_type' => 'number', 'category' => 'payments',
            'is_editable' => true,
        ])->save();
        $svc = app(AdminApprovalService::class);
        $first = $svc->request(AdminApprovalRequest::TYPE_SETTING_CHANGE, $a, 'setting',
            (string) $setting->id,
            ['key' => $setting->setting_key, 'value' => 20, 'old_value' => 10], 'r');
        // Same maker + payload dedupes; different maker/payload does not.
        $this->assertSame($first->id, $svc->request(AdminApprovalRequest::TYPE_SETTING_CHANGE,
            $a, 'setting', (string) $setting->id,
            ['key' => $setting->setting_key, 'value' => 20, 'old_value' => 10], 'r')->id);
        $second = $svc->request(AdminApprovalRequest::TYPE_SETTING_CHANGE, $b, 'setting',
            (string) $setting->id,
            ['key' => $setting->setting_key, 'value' => 30, 'old_value' => 10], 'r');
        $this->assertNotSame($first->id, $second->id);

        // Setting moved since request -> stale approval 409, value kept.
        $setting->forceFill(['setting_value' => 15])->save();
        try {
            $svc->approve($first, $b);
            $this->fail('stale setting approval executed');
        } catch (\RuntimeException $e) {
            $this->assertSame(409, $e->getCode());
        }
        $this->assertSame(15, $setting->fresh()->typedValue());
    }

    public function test_69_cancellation_processes_all_tickets(): void
    {
        $organizerUser = $this->user('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $event = Event::factory()->create(['organizer_id' => $organizer->id, 'status' => 'published']);
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);
        $order = \App\Features\Checkout\Models\Order::factory()->create([
            'event_id' => $event->id, 'total_amount' => 0, 'subtotal' => 0, 'status' => 'pending',
        ]);
        Ticket::factory()->count(5)->create([
            'event_id' => $event->id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
            'order_id' => $order->id, 'user_id' => null,
        ]);
        $result = app(EventCancellationService::class)->cancel($event, 'test', $organizerUser);
        $this->assertSame(5, $result['tickets_voided']);
        $this->assertSame('cancelled', $event->fresh()->status);
        $this->assertSame(0, Ticket::where('event_id', $event->id)->where('status', 'valid')->count());
    }

    public function test_70_csp_unknown_directive_bucketed(): void
    {
        $this->postJson('/api/csp-report', ['csp-report' => [
            'effective-directive' => 'evil-directive-xyz',
            'blocked-uri' => 'https://evil.example/x',
            'document-uri' => 'https://eventiq.example/',
        ]])->assertNoContent();
        $this->assertDatabaseHas('csp_violation_reports', ['directive' => 'unknown']);
        $this->assertDatabaseMissing('csp_violation_reports', ['directive' => 'evil-directive-xyz']);
    }

    public function test_72_newsletter_double_opt_in(): void
    {
        Mail::fake();
        $this->postJson('/api/newsletter/subscribe', ['email' => 'victim@example.com'])
            ->assertStatus(202);
        $sub = NewsletterSubscriber::where('email', 'victim@example.com')->firstOrFail();
        $this->assertSame('pending', $sub->status);
        $this->assertNotNull($sub->confirmation_token_hash);
        $this->getJson('/api/newsletter/confirm/'.str_repeat('a', 64))->assertStatus(404);
        $this->assertSame('pending', $sub->fresh()->status);
    }

    public function test_73_tier_image_production_policy(): void
    {
        config(['app.env' => 'production', 'ticketing.tier_image_allowed_hosts' => 'cdn.example.com,localhost']);
        $this->assertNotNull(TierImageUrl::error('http://127.0.0.1:8080/x.png'));
        $this->assertNotNull(TierImageUrl::error('http://localhost/x.png'));
        $this->assertNotNull(TierImageUrl::error('http://cdn.example.com/x.png'));
        $this->assertNotNull(TierImageUrl::error('https://cdn.example.com:8443/x.png'));
        $this->assertNull(TierImageUrl::error('https://cdn.example.com/x.png'));
    }

    public function test_74_75_safe_defaults(): void
    {
        // Default mailer is not 'log' when APP_ENV=production (config
        // file logic; testing env keeps log).
        $mail = file_get_contents(config_path('mail.php'));
        $this->assertStringContainsString("'production' ? 'smtp'", $mail);
        $this->assertStringNotContainsString("env('LOG_LEVEL', 'debug')",
            file_get_contents(config_path('logging.php')));
    }
}

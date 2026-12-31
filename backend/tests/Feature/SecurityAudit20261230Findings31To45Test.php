<?php

namespace Tests\Feature;

use App\Features\Analytics\Services\SalesAnalyticsService;
use App\Features\ApiKeys\Jobs\DeliverWebhookJob;
use App\Features\ApiKeys\Services\WebhookDispatcher;
use App\Features\ApiKeys\Services\WebhookHttpClient;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\OrderItem;
use App\Features\Checkout\Models\Ticket;
use App\Features\Checkout\Services\CartValidationService;
use App\Features\Compliance\Jobs\PurgeTicketJob;
use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Features\Compliance\Models\ComplianceReportSchedule;
use App\Features\Delivery\Jobs\SendTicketDeliveryJob;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Delivery\Services\TicketResendService;
use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use App\Models\Webhook;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Regression tests for security-audit findings #31-45
 * (FINAL-REPORT 2026-12-30). #42 and #44 are the same
 * unverified-delivery-contact defect, covered once.
 */
class SecurityAudit20261230Findings31To45Test extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();
        foreach (['delivery-resend', 'email-templates-send-test'] as $key) {
            RateLimiter::clear($key);
        }
    }

    private function makeUserWithRole(string $roleName): User
    {
        $role = Role::firstOrCreate(['name' => $roleName], ['description' => $roleName, 'isSystemRole' => true]);
        $user = User::factory()->create(['role' => $roleName, 'role_id' => $role->id]);
        $user->roles()->attach($role);

        return $user->fresh();
    }

    // #31
    public function test_scrub_quarantines_malformed_json_fields(): void
    {
        // changed_fields is a json column on Postgres, where a
        // malformed payload cannot exist (insert raises 22P02);
        // the quarantine path is for legacy SQLite/text rows.
        // On Postgres assert the equivalent guarantee for a valid
        // payload carrying a secret: dry-run leaves it, the scrub
        // removes it.
        $isPgsql = DB::getDriverName() === 'pgsql';
        $id = (string) Str::uuid();
        DB::table('audit_logs')->insert([
            'id' => $id,
            'user_id' => null,
            'action' => 'user_login',
            'target_type' => 'user',
            'target_id' => 'target-1',
            'target_name' => 'Target One',
            'status' => 'success',
            'compliance_classification' => 'internal',
            'source' => 'web',
            'description' => 'legacy row',
            'changed_fields' => $isPgsql
                ? '{"password":"hunter2"}'
                : '{"password":"hunter2", broken',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->artisan('audit:scrub-sensitive', ['--dry-run' => true])->assertSuccessful();
        $this->assertStringContainsString('hunter2', DB::table('audit_logs')->where('id', $id)->value('changed_fields'));

        $this->artisan('audit:scrub-sensitive')->assertSuccessful();
        $value = DB::table('audit_logs')->where('id', $id)->value('changed_fields');
        $this->assertStringNotContainsString('hunter2', $value);
        if ($isPgsql) {
            $this->assertArrayHasKey('password', json_decode($value, true));
        } else {
            $this->assertSame(['_quarantined_malformed_json' => true], json_decode($value, true));
        }
    }

    // #32
    public function test_cohort_repeat_buyers_computed_in_sql(): void
    {
        $organizer = Organizer::factory()->create();
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $priorEvent = Event::factory()->create(['organizer_id' => $organizer->id]);
        $repeatBuyer = User::factory()->create();
        $newBuyer = User::factory()->create();

        $mk = function (Event $e, User $u, $at) {
            $order = Order::factory()->create([
                'event_id' => $e->id, 'user_id' => $u->id,
                'status' => 'completed', 'currency' => 'NGN', 'total_amount' => 100,
            ]);
            $order->forceFill(['created_at' => $at, 'updated_at' => $at])->save();
        };
        $mk($priorEvent, $repeatBuyer, now()->subDays(40));
        $mk($event, $repeatBuyer, now()->subDay());
        $mk($event, $newBuyer, now()->subDay());

        $range = app(SalesAnalyticsService::class)->rangeBetween(now()->subDays(7)->utc(), now()->addDay()->utc());
        $tabs = app(SalesAnalyticsService::class)->detailedTabs($event->id, $organizer->id, $range);

        $this->assertSame(2, $tabs['cohorts']['buyers']);
        $this->assertSame(1, $tabs['cohorts']['repeat_buyers']);
        $this->assertSame(1, $tabs['cohorts']['first_time_buyers']);
    }

    // #33
    public function test_webhook_test_does_not_reactivate_disabled_webhook(): void
    {
        $webhook = Webhook::factory()->create(['status' => 'disabled', 'failure_count' => 3]);
        $client = new class extends WebhookHttpClient
        {
            public function post(string $url, string $body, array $headers, int $timeoutSeconds): array
            {
                return ['status' => 200, 'body' => 'ok', 'error' => null, 'duration_ms' => 1];
            }
        };
        $this->app->instance(WebhookHttpClient::class, $client);

        $result = app(WebhookDispatcher::class)->test($webhook);

        $this->assertTrue($result['success']);
        $fresh = $webhook->fresh();
        $this->assertSame('disabled', $fresh->status);
        $this->assertSame(3, (int) $fresh->failure_count);

        // A real (non-test) delivery to the disabled webhook is dropped.
        (new DeliverWebhookJob($webhook->id, (string) Str::uuid(), 'order.created', ['id' => (string) Str::uuid()], 1))
            ->handle($client);
        $this->assertSame(1, DB::table('webhook_delivery_logs')->where('webhook_id', $webhook->id)->count());
    }

    // #34 + #35
    public function test_checkin_stats_capacity_scoped_and_export_masks_staff_emails(): void
    {
        $staff = $this->makeUserWithRole('venue_staff');
        $assigned = Event::factory()->create(['capacity' => 50]);
        $assigned->venueStaff()->attach($staff);
        $other = Event::factory()->create(['capacity' => 9999]);
        Ticket::factory()->create([
            'event_id' => $assigned->id,
            'status' => 'valid',
            'attendee_name' => 'Ada Attendee',
            'attendee_email' => 'ada.attendee@example.com',
        ]);

        // Capacity of an inaccessible event must not leak.
        $stats = $this->actingAs($staff, 'sanctum')
            ->getJson("/api/venue/check-ins/stats?event_id={$other->id}")->assertOk();
        $this->assertNotSame(9999, $stats->json('data.totalCapacity'));

        $own = $this->actingAs($staff, 'sanctum')
            ->getJson("/api/venue/check-ins/stats?event_id={$assigned->id}")->assertOk();
        $this->assertSame(50, $own->json('data.totalCapacity'));

        // Assigned door staff get masked emails in the CSV export.
        $export = $this->actingAs($staff, 'sanctum')
            ->get('/api/venue/check-ins/export?format=csv')->assertOk();
        $csv = $export->streamedContent();
        $this->assertStringContainsString('Ada Attendee', $csv);
        $this->assertStringNotContainsString('ada.attendee@example.com', $csv);
    }

    // #36
    public function test_cart_update_caps_items_and_quantity(): void
    {
        $user = User::factory()->create();

        $this->actingAs($user, 'sanctum')->putJson('/api/cart', [
            'cart' => array_fill(0, 51, ['ticketTierId' => 1, 'quantity' => 1]),
        ])->assertStatus(422);

        $this->actingAs($user, 'sanctum')->putJson('/api/cart', [
            'cart' => [['ticketTierId' => 1, 'quantity' => 1001]],
        ])->assertStatus(422);

        $this->actingAs($user, 'sanctum')->putJson('/api/cart', [
            'cart' => [['ticketTierId' => 1, 'quantity' => 2]],
        ])->assertOk();
    }

    // #37
    public function test_wallet_pass_refused_for_refunded_ticket(): void
    {
        $user = User::factory()->create();
        $ticket = Ticket::factory()->create([
            'user_id' => $user->id,
            'status' => 'refunded',
            'qr_code_data' => 'raw-qr-payload',
        ]);

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/tickets/{$ticket->id}/wallet-pass")
            ->assertForbidden()
            ->assertJsonPath('reason', 'ticket_blocked');
        $this->actingAs($user, 'sanctum')
            ->getJson("/api/tickets/{$ticket->id}/wallet-pass/download")
            ->assertForbidden();
    }

    // #38
    public function test_per_customer_limit_recheck_counts_pending_orders(): void
    {
        $user = User::factory()->create();
        $event = Event::factory()->create();
        $tier = TicketTier::factory()->create(['event_id' => $event->id, 'max_per_customer' => 2]);
        $service = app(CartValidationService::class);

        $this->assertNull($service->perCustomerLimitExceeded($user, [$tier]));

        // Two concurrent pending orders of 2 each: post-creation
        // recheck must see 4 held > limit 2.
        foreach (range(1, 2) as $i) {
            $order = Order::factory()->create([
                'user_id' => $user->id, 'event_id' => $event->id, 'status' => 'pending',
            ]);
            OrderItem::create([
                'order_id' => $order->id, 'ticket_tier_id' => $tier->id,
                'quantity' => 2, 'unit_price' => 10,
            ]);
        }

        $this->assertNotNull($service->perCustomerLimitExceeded($user, [$tier]));
    }

    // #39
    public function test_plain_admin_cannot_delete_restricted_report_or_others_schedule(): void
    {
        Storage::fake('local');
        $plain = $this->makeUserWithRole('admin');
        $owner = $this->makeUserWithRole('admin');
        $super = $this->makeUserWithRole('admin');
        $super->forceFill(['role' => 'superadmin'])->save();

        $report = ComplianceReportGeneration::create([
            'report_code' => 'access_audit',
            'status' => 'ready',
            'includes_restricted' => true,
            'requested_by' => $owner->id,
        ]);
        $this->actingAs($plain, 'sanctum')
            ->deleteJson("/api/admin/compliance/reports/{$report->id}")
            ->assertForbidden();
        $this->assertNotNull(ComplianceReportGeneration::find($report->id));

        $schedule = ComplianceReportSchedule::create([
            'report_code' => 'access_audit',
            'frequency' => 'daily',
            'filters' => [],
            'requested_by' => $owner->id,
            'is_active' => true,
        ]);
        $this->actingAs($plain, 'sanctum')
            ->deleteJson("/api/admin/compliance/reports/schedules/{$schedule->id}")
            ->assertForbidden();
        $this->assertNotNull(ComplianceReportSchedule::find($schedule->id));

        // Owner can delete their own schedule; superadmin the report.
        $this->actingAs($owner, 'sanctum')
            ->deleteJson("/api/admin/compliance/reports/schedules/{$schedule->id}")
            ->assertOk();
        $this->actingAs($super->fresh(), 'sanctum')
            ->deleteJson("/api/admin/compliance/reports/{$report->id}")
            ->assertOk();
    }

    // #40
    public function test_purge_job_audit_record_contains_no_attendee_pii(): void
    {
        $ticket = Ticket::factory()->create([
            'status' => 'valid',
            'attendee_name' => 'Purged Person',
            'attendee_email' => 'purged.person@example.com',
        ]);

        (new PurgeTicketJob($ticket->id, 'retention', null))
            ->handle(app(\App\Features\Compliance\Services\AuditLogService::class));

        $this->assertNull($ticket->fresh()->attendee_name);
        $rows = DB::table('audit_logs')->where('action', 'ticket.purged')->get();
        $this->assertNotEmpty($rows);
        $blob = json_encode($rows);
        $this->assertStringNotContainsString('Purged Person', $blob);
        $this->assertStringNotContainsString('purged.person@example.com', $blob);
    }

    // #41
    public function test_dashboard_overview_and_revenue_sort(): void
    {
        $organizerUser = $this->makeUserWithRole('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $small = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addDays(5), 'end_datetime' => now()->addDays(5)->addHours(2),
        ]);
        $big = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addDays(6), 'end_datetime' => now()->addDays(6)->addHours(2),
        ]);
        foreach ([[$small, 100], [$big, 900]] as [$event, $amount]) {
            $tier = TicketTier::factory()->create(['event_id' => $event->id]);
            $order = Order::factory()->create([
                'event_id' => $event->id, 'status' => 'completed',
                'currency' => 'NGN', 'total_amount' => $amount,
            ]);
            OrderItem::create([
                'order_id' => $order->id, 'ticket_tier_id' => $tier->id,
                'quantity' => 1, 'unit_price' => $amount,
            ]);
        }

        $overview = $this->actingAs($organizerUser, 'sanctum')
            ->getJson('/api/organizer/dashboard/overview?dateRange=all_time')->assertOk();
        $this->assertSame(2, $overview->json('metrics.totalEvents'));
        $this->assertEqualsWithDelta(1000.0, (float) $overview->json('metrics.totalRevenue'), 0.01);

        $events = $this->actingAs($organizerUser, 'sanctum')
            ->getJson('/api/organizer/dashboard/events?sortBy=revenue&sortOrder=desc&perPage=1')->assertOk();
        $this->assertSame($big->id, $events->json('events.0.id'));
        $this->assertSame(2, $events->json('total'));

        $asc = $this->actingAs($organizerUser, 'sanctum')
            ->getJson('/api/organizer/dashboard/events?sortBy=tickets&sortOrder=asc&perPage=2')->assertOk();
        $this->assertCount(2, $asc->json('events'));
    }

    // #42 + #44
    public function test_purchase_delivery_ignores_unverified_delivery_contacts(): void
    {
        Queue::fake();
        $user = User::factory()->create([
            'email' => 'owner@example.com',
            'phone' => '+2348011111111',
            'email_verified_at' => now(),
        ]);
        DB::table('delivery_preferences')->insert([
            'user_id' => $user->id,
            'email_address' => Crypt::encryptString('victim@example.com'),
            'email_verified' => false,
            'sms_enabled' => true,
            'phone_number' => Crypt::encryptString('+2348099999999'),
            'phone_verified' => false,
            'created_at' => now(),
            'updated_at' => now(),
        ]);
        $event = Event::factory()->create(['title' => 'Gala']);
        $order = Order::factory()->create([
            'user_id' => $user->id, 'event_id' => $event->id, 'status' => 'completed',
        ]);

        app(TicketResendService::class)->dispatchPurchaseEmail($order->fresh(['user', 'event']));

        Queue::assertPushed(SendTicketDeliveryJob::class, function ($job) {
            return $job->channel === 'email' && ($job->data['to'] ?? null) === 'owner@example.com';
        });
        Queue::assertPushed(SendTicketDeliveryJob::class, function ($job) {
            return $job->channel === 'sms' && ($job->data['to'] ?? null) === '+2348011111111';
        });
        Queue::assertNotPushed(SendTicketDeliveryJob::class, function ($job) {
            return in_array($job->data['to'] ?? null, ['victim@example.com', '+2348099999999'], true);
        });
    }

    // #43
    public function test_resend_budget_not_reset_by_successful_delivery(): void
    {
        $user = User::factory()->create();
        $ticket = Ticket::factory()->create(['user_id' => $user->id, 'status' => 'valid']);
        foreach (range(1, TicketResendService::RESEND_ATTEMPTS_PER_DAY) as $i) {
            DeliveryEvent::factory()->create([
                'ticket_id' => $ticket->id,
                'user_id' => $user->id,
                'channel' => 'email',
                'status' => 'sent',
                'attempt_count' => 1,
                'max_attempts' => 3,
                'recipient' => $user->email,
                'last_attempt_at' => now()->subMinutes($i),
            ]);
        }

        $result = app(TicketResendService::class)->resend($ticket, 'email', $user->email, $user);

        $this->assertFalse($result['ok']);
        $this->assertSame(429, $result['http']);
        $this->assertSame('resend_budget_exceeded', $result['reason']);
    }

    // #45
    public function test_email_template_send_test_caps_variables(): void
    {
        Mail::fake();
        $admin = $this->makeUserWithRole('admin');
        $template = EmailTemplate::factory()->create();

        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/email-templates/send-test', [
            'template_id' => $template->id,
            'recipient_email' => 'test@example.com',
            'variables' => array_fill_keys(array_map(fn ($i) => "k{$i}", range(1, 101)), 'v'),
        ])->assertStatus(422);

        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/email-templates/send-test', [
            'template_id' => $template->id,
            'recipient_email' => 'test@example.com',
            'variables' => ['user.name' => str_repeat('x', 1001)],
        ])->assertStatus(422);

        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/email-templates/send-test', [
            'template_id' => $template->id,
            'recipient_email' => 'test@example.com',
            'variables' => ['user.name' => 'Ada'],
        ])->assertOk();
    }
}

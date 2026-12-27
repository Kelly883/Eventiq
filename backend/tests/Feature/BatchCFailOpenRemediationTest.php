<?php

namespace Tests\Feature;

use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Features\Compliance\Models\ComplianceReportSchedule;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payouts\Models\Payout;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\Session;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Batch C FAIL-OPEN remediation backend: steps 202-204, 209-214.
 */
class BatchCFailOpenRemediationTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'superadmin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
    }

    private function makeUser(string $role = 'attendee', array $attrs = []): User
    {
        $user = User::factory()->create(array_merge([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ], $attrs));
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user;
    }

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

    // ---- 202: fraud sort by status / order id / buyer email ----

    public function test_fraud_alerts_sort_by_status_and_order_id(): void
    {
        $admin = $this->makeUser('admin');
        foreach (['pending', 'rejected', 'dismissed'] as $status) {
            FraudEvent::factory()->create(['status' => $status]);
        }

        $response = $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?sort_by=status&sort_order=asc');
        $response->assertOk();
        $statuses = collect($response->json('data'))->pluck('status')->all();
        $sorted = $statuses;
        sort($sorted);
        $this->assertSame($sorted, $statuses);

        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?sort_by=order_id&sort_order=desc')
            ->assertOk();
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?sort_by=user_email')
            ->assertOk();
        // Unknown sort fields still rejected by validation.
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/fraud/alerts?sort_by=password')
            ->assertStatus(422);
    }

    // ---- 203: delivery settings ----

    public function test_delivery_settings_get_defaults_and_patch_round_trip(): void
    {
        $user = $this->makeUser('attendee', ['email' => 'buyer@example.com', 'emailVerified' => true, 'email_verified_at' => now()]);
        $headers = $this->bearerFor($user);

        $this->withHeaders($headers)->getJson('/api/users/me/delivery-settings')
            ->assertOk()
            ->assertJsonPath('data.email_enabled', true)
            ->assertJsonPath('data.primary_method', 'email')
            ->assertJsonPath('data.delivery_timing', 'immediate');

        $this->withHeaders($headers)->patchJson('/api/users/me/delivery-settings', [
            'email_enabled' => true,
            'sms_enabled' => true,
            'dashboard_enabled' => true,
            'email_address' => 'buyer@example.com',
            'phone_number' => '+2348012345678',
            'primary_method' => 'email',
            'backup_method' => 'sms',
            'delivery_timing' => 'scheduled_24h_before',
            'receive_confirmation' => true,
            'receive_reminders' => false,
            'language_preference' => 'he',
            'event_cancellations' => true,
            'refund_confirmations' => true,
            'promotional_offers' => false,
        ])->assertOk()
            ->assertJsonPath('data.sms_enabled', true)
            ->assertJsonPath('data.email_verified', true)
            ->assertJsonPath('data.phone_verified', false)
            ->assertJsonPath('data.delivery_timing', 'scheduled_24h_before')
            ->assertJsonPath('data.language_preference', 'he');

        // Email/phone are stored encrypted, not plaintext.
        $row = DB::table('delivery_preferences')->where('user_id', $user->id)->first();
        $this->assertNotSame('buyer@example.com', $row->email_address);
        $this->assertNotSame('+2348012345678', $row->phone_number);
        // Notification mirrors kept in sync.
        $this->assertEquals(1, (int) $row->email_ticket_updates);
        $this->assertEquals(0, (int) $row->email_event_reminders);
        $this->assertEquals(0, (int) $row->email_marketing);
    }

    public function test_delivery_settings_guards(): void
    {
        $user = $this->makeUser();
        $headers = $this->bearerFor($user);

        // Backup must differ from primary.
        $this->withHeaders($headers)->patchJson('/api/users/me/delivery-settings', [
            'primary_method' => 'email', 'backup_method' => 'email',
        ])->assertStatus(422);

        // At least one method must stay enabled.
        $this->withHeaders($headers)->patchJson('/api/users/me/delivery-settings', [
            'email_enabled' => false, 'sms_enabled' => false, 'dashboard_enabled' => false,
        ])->assertStatus(422);

    }

    public function test_delivery_settings_requires_authentication(): void
    {
        $this->getJson('/api/users/me/delivery-settings')->assertUnauthorized();
    }

    // ---- 204: wallet pass honest 501 when unconfigured ----

    public function test_wallet_pass_returns_501_when_not_configured(): void
    {
        config(['wallet.apple.pass_type_identifier' => null]);
        $user = $this->makeUser();
        $ticket = \App\Features\Checkout\Models\Ticket::factory()->create(['user_id' => $user->id]);

        $this->withHeaders($this->bearerFor($user))
            ->postJson("/api/tickets/{$ticket->id}/wallet-pass")
            ->assertStatus(501)
            ->assertJsonPath('reason', 'wallet_not_configured');
    }

    // ---- 209: refund explanation max 500 ----

    public function test_refund_explanation_limit_is_500(): void
    {
        $request = new \App\Features\Refunds\Requests\StoreRefundRequest();
        $rules = $request->rules();
        $this->assertContains('max:500', $rules['explanation']);
        $this->assertNotContains('max:5000', $rules['explanation']);
    }

    // ---- 210: organizer payout retry + revenue filter ----

    public function test_organizer_can_retry_own_failed_payout_only(): void
    {
        Queue::fake();
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);
        $other = $this->makeUser('organizer');
        Organizer::factory()->create(['user_id' => $other->id, 'userId' => $other->id]);

        $payout = Payout::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'failed',
            'retry_count' => 0,
            'next_retry_at' => now()->subMinute(),
        ]);

        // Foreign organizer cannot retry (PRD 265: 404 anti-enumeration).
        $this->actingAs($other, 'sanctum')
            ->postJson("/api/organizer/payouts/{$payout->id}/retry")
            ->assertNotFound();

        // Owner without a payout method gets an honest 422 up front
        // (retry pre-check mirrors the transfer job's gates) instead
        // of a dispatched retry that fails silently in the queue.
        $this->actingAs($owner, 'sanctum')
            ->postJson("/api/organizer/payouts/{$payout->id}/retry")
            ->assertStatus(422)
            ->assertJsonPath('error', 'payout_no_method');
        $this->assertFalse(AuditLog::where('action', 'payout.retry_requested')->exists());

        OrganizerPayoutMethod::create([
            'organizer_id' => $organizer->id,
            'bank_code' => '058',
            'bank_name' => 'GTBank',
            'account_number' => '0123456789',
            'account_name' => 'Test Organizer',
            'is_default' => true,
            'verification_status' => 'verified',
            'verified_at' => now(),
        ]);

        // Owner can; job dispatched once, audited.
        $this->actingAs($owner, 'sanctum')
            ->postJson("/api/organizer/payouts/{$payout->id}/retry")
            ->assertOk()
            ->assertJsonPath('data.id', $payout->id);
        $this->assertTrue(AuditLog::where('action', 'payout.retry_requested')->exists());

        // Non-retryable payout rejected.
        $pending = Payout::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'pending',
        ]);
        $this->actingAs($owner, 'sanctum')
            ->postJson("/api/organizer/payouts/{$pending->id}/retry")
            ->assertStatus(422);
    }

    public function test_admin_settlements_revenue_range_filter(): void
    {
        $admin = $this->makeUser('admin');
        Payout::factory()->create(['gross_revenue' => '5000.00']);
        Payout::factory()->create(['gross_revenue' => '50000.00']);

        $response = $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/settlements?min_revenue=10000');
        $response->assertOk();
        $rows = $response->json('data') ?? $response->json('payouts') ?? [];
        $this->assertCount(1, $rows);

        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/settlements?min_revenue=9000&max_revenue=100')
            ->assertStatus(422);
    }

    // ---- 211: bulk actions ----

    public function test_bulk_suspend_and_unsuspend_users_with_partial_failure(): void
    {
        $admin = $this->makeUser('admin');
        $this->makeUser('superadmin');
        $victim = $this->makeUser();
        $victim2 = $this->makeUser();
        $otherAdmin = $this->makeUser('admin');

        // Reason required for suspend.
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/users/bulk', [
            'action' => 'suspend', 'ids' => [$victim->id],
        ])->assertStatus(422);

        $response = $this->actingAs($admin, 'sanctum')->postJson('/api/admin/users/bulk', [
            'action' => 'suspend',
            'ids' => [$victim->id, $victim2->id, $otherAdmin->id, (string) Str::uuid()],
            'reason' => 'Policy violation',
        ]);
        $response->assertOk()
            ->assertJsonPath('data.succeeded', 2)
            ->assertJsonPath('data.failed', 2);
        $this->assertSame('suspended', $victim->fresh()->status);
        $this->assertSame('active', $otherAdmin->fresh()->status);
        $this->assertTrue(AuditLog::where('action', 'user_bulk_suspend')->exists());

        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/users/bulk', [
            'action' => 'unsuspend', 'ids' => [$victim->id],
        ])->assertOk()->assertJsonPath('data.succeeded', 1);
        $this->assertSame('active', $victim->fresh()->status);

        // Non-admin cannot bulk.
        $this->actingAs($victim, 'sanctum')->postJson('/api/admin/users/bulk', [
            'action' => 'unsuspend', 'ids' => [$victim2->id],
        ])->assertForbidden();
    }

    public function test_bulk_event_actions(): void
    {
        $admin = $this->makeUser('admin');
        $organizerUser = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $organizerUser->id, 'userId' => $organizerUser->id]);
        $eventA = Event::factory()->create(['organizer_id' => $organizer->id, 'status' => 'draft']);
        $eventB = Event::factory()->create(['organizer_id' => $organizer->id, 'status' => 'published']);

        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/events/bulk', [
            'action' => 'approve', 'ids' => [$eventA->id],
        ])->assertOk()->assertJsonPath('data.succeeded', 1);

        // Flag requires a reason.
        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/events/bulk', [
            'action' => 'flag', 'ids' => [$eventB->id],
        ])->assertStatus(422);

        $this->actingAs($admin, 'sanctum')->postJson('/api/admin/events/bulk', [
            'action' => 'flag', 'ids' => [$eventB->id], 'reason' => 'Needs review',
        ])->assertOk()->assertJsonPath('data.succeeded', 1);
        $this->assertTrue(AuditLog::where('action', 'event_bulk_flag')->exists());
    }

    // ---- 212: compliance definitions/search/preview/delete/schedule ----

    public function test_compliance_six_definitions_generate_search_preview_delete(): void
    {
        Storage::fake('local');
        $admin = $this->makeUser('admin');

        $list = $this->actingAs($admin, 'sanctum')->getJson('/api/admin/compliance/reports');
        $list->assertOk();
        $codes = collect($list->json('definitions'))->pluck('code')->all();
        foreach (['access_audit', 'order_summary', 'payment_audit', 'refund_summary', 'payout_summary', 'user_access'] as $code) {
            $this->assertContains($code, $codes);
        }

        $ids = [];
        foreach (['payment_audit', 'refund_summary', 'payout_summary', 'user_access'] as $code) {
            $response = $this->actingAs($admin, 'sanctum')
                ->postJson('/api/admin/compliance/reports/generate', ['reportCode' => $code, 'filters' => []]);
            $response->assertOk()->assertJsonPath('status', 'ready');
            $ids[$code] = $response->json('id');
        }

        // Search narrows to the matching definition.
        $search = $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/compliance/reports?search=payment');
        $search->assertOk();
        $found = collect($search->json('reports'))->pluck('report_code')->unique()->all();
        $this->assertSame(['payment_audit'], $found);

        // Preview returns headers/rows without downloading.
        $preview = $this->actingAs($admin, 'sanctum')
            ->getJson("/api/admin/compliance/reports/{$ids['user_access']}/preview");
        $preview->assertOk()->assertJsonPath('preview.total_rows', 1);
        $this->assertContains('role', $preview->json('preview.headers'));
        // Emails are PII and excluded from this report by design.
        $this->assertNotContains('email', $preview->json('preview.headers'));

        // Delete removes row + file, audited.
        $generation = ComplianceReportGeneration::findOrFail($ids['payout_summary']);
        $path = $generation->result_location;
        $this->actingAs($admin, 'sanctum')
            ->deleteJson("/api/admin/compliance/reports/{$ids['payout_summary']}")
            ->assertOk();
        $this->assertNull(ComplianceReportGeneration::find($ids['payout_summary']));
        Storage::disk('local')->assertMissing($path);
        $this->assertTrue(AuditLog::where('action', 'compliance_report.deleted')->exists());
    }

    public function test_compliance_schedule_lifecycle_and_runner(): void
    {
        Storage::fake('local');
        $admin = $this->makeUser('admin');

        $created = $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/compliance/reports/schedules', [
                'report_code' => 'order_summary', 'frequency' => 'weekly',
            ]);
        $created->assertCreated()->assertJsonPath('data.frequency', 'weekly');
        $scheduleId = $created->json('data.id');

        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/compliance/reports/schedules', [
                'report_code' => 'nope', 'frequency' => 'weekly',
            ])->assertStatus(422);

        // Make it due and run the scheduler command: a generation is
        // created and next_run_at advances past now.
        ComplianceReportSchedule::whereKey($scheduleId)
            ->update(['next_run_at' => now()->subMinute()]);
        $this->artisan('compliance:run-scheduled-reports')->assertExitCode(0);
        $this->assertTrue(
            ComplianceReportGeneration::where('report_code', 'order_summary')->exists()
        );
        $schedule = ComplianceReportSchedule::findOrFail($scheduleId);
        $this->assertTrue($schedule->next_run_at->isFuture());
        $this->assertNotNull($schedule->last_run_at);

        $this->actingAs($admin, 'sanctum')
            ->deleteJson("/api/admin/compliance/reports/schedules/{$scheduleId}")
            ->assertOk();
        $this->assertNull(ComplianceReportSchedule::find($scheduleId));
    }

    // ---- 214: registered devices ----

    public function test_registered_devices_list_update_delete_own_only(): void
    {
        $user = $this->makeUser();
        $other = $this->makeUser();
        $device = PushNotificationDevice::factory()->create([
            'user_id' => $user->id, 'device_name' => 'Pixel', 'last_sync_at' => now(),
        ]);
        $foreign = PushNotificationDevice::factory()->create(['user_id' => $other->id]);
        $headers = $this->bearerFor($user);

        $list = $this->withHeaders($headers)->getJson('/api/notifications/device-tokens');
        $list->assertOk()->assertJsonCount(1, 'data');
        $this->assertArrayNotHasKey('device_token', $list->json('data.0'));
        $this->assertArrayNotHasKey('token_hash', $list->json('data.0'));

        $this->withHeaders($headers)
            ->patchJson("/api/notifications/device-tokens/{$device->id}", ['device_name' => 'Pixel 9', 'locale' => 'he'])
            ->assertOk()->assertJsonPath('data.device_name', 'Pixel 9')
            ->assertJsonPath('data.locale', 'he');

        // Foreign device: not found, not leaked.
        $this->withHeaders($headers)
            ->patchJson("/api/notifications/device-tokens/{$foreign->id}", ['device_name' => 'x'])
            ->assertNotFound();
        $this->withHeaders($headers)
            ->deleteJson("/api/notifications/device-tokens/{$foreign->id}")
            ->assertNotFound();

        $this->withHeaders($headers)
            ->deleteJson("/api/notifications/device-tokens/{$device->id}")
            ->assertOk();
        $this->assertNull(PushNotificationDevice::find($device->id));
    }
}

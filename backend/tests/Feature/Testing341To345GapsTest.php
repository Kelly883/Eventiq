<?php

namespace Tests\Feature;

use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Models\PushNotificationTemplate;
use App\Models\Role;
use App\Models\User;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * PRD steps 341-345 testing gaps (backend side). The endpoint suites
 * for these flows are already extensive (PushNotification tests,
 * Payout/SettlementEngine tests, Compliance tests, OfflineSync
 * tests, Payment tests); this file only pins prompt items those suites assert
 * separately or not at all. Deliberate deviations kept:
 *  - 342 prompt body is empty ("Testing - Step 18"); scope is the
 *    revenue-settlement/payouts flow it names.
 *  - 343 compliance reports are CSV-only and unscheduled (PDF/JSON
 *    report formats are 422, never faked); audit-log export still
 *    streams CSV or JSON.
 *  - 344 offline sync is this-device only (no cross-device listing
 *    or toggling another user's device).
 *  - 345 no Stripe Connect/Elements: Paystack/Flutterwave saved
 *    methods + organizer payout bank accounts; payment-settings is
 *    read-only, there is no connect/write endpoint to call.
 */
class Testing341To345GapsTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Queue::fake();
        foreach (['push-templates', 'push-templates-send-test', 'push-device-token',
            'compliance-list', 'compliance-export', 'compliance-report-generate',
            'payouts-list', 'admin-settlements-read', 'admin-settlements-write',
            'payment-method-read', 'payment-method-write',
            'payment-method-set-default', 'organizer-payment-settings'] as $bucket) {
            RateLimiter::for($bucket, fn () => Limit::perMinute(9999));
        }
    }

    private function makeUser(string $role = 'attendee'): User
    {
        Role::firstOrCreate(['name' => $role], ['description' => $role, 'isSystemRole' => true]);
        $user = User::factory()->create(['role' => $role, 'emailVerified' => true]);
        $user->roles()->attach(Role::where('name', $role)->first());
        if ($role === 'organizer') {
            $user->organizer()->firstOrCreate([], ['displayName' => 'Org 341']);
        }

        return $user;
    }

    // Step 341: push notifications ------------------------------------

    public function test_push_template_mutations_reject_non_admin(): void
    {
        $template = PushNotificationTemplate::factory()->create();
        $user = $this->actingAs($this->makeUser(), 'sanctum');

        $user->patchJson("/api/admin/push-templates/{$template->id}", ['title' => 'Nope'])
            ->assertForbidden();
        $user->deleteJson("/api/admin/push-templates/{$template->id}")->assertForbidden();
        $user->postJson('/api/admin/push-templates/send-test', [
            'user_id' => $this->makeUser()->id, 'title' => 'Hi', 'body' => 'There',
        ])->assertForbidden();
        $this->assertNotSame('Nope', $template->fresh()->title);
        $this->assertNull($template->fresh()->deleted_at);
    }

    public function test_push_template_missing_is_404_and_oversize_update_is_422(): void
    {
        $admin = $this->actingAs($this->makeUser('admin'), 'sanctum');
        $template = PushNotificationTemplate::factory()->create();

        foreach ([Str::uuid()->toString(), 'not-a-uuid'] as $missing) {
            $admin->patchJson("/api/admin/push-templates/{$missing}", ['title' => 'X'])
                ->assertNotFound();
            $admin->deleteJson("/api/admin/push-templates/{$missing}")->assertNotFound();
        }
        // Title/body caps apply on update too, not just create.
        $admin->patchJson("/api/admin/push-templates/{$template->id}", [
            'title' => str_repeat('a', 66),
        ])->assertStatus(422)->assertJsonValidationErrors(['title']);
        $admin->patchJson("/api/admin/push-templates/{$template->id}", [
            'body' => str_repeat('b', 179),
        ])->assertStatus(422)->assertJsonValidationErrors(['body']);
        // Boundary values pass.
        $admin->patchJson("/api/admin/push-templates/{$template->id}", [
            'title' => str_repeat('a', 65), 'body' => str_repeat('b', 178),
        ])->assertOk();
    }

    public function test_send_test_push_nonexistent_user_is_404_not_422(): void
    {
        $admin = $this->actingAs($this->makeUser('admin'), 'sanctum');

        foreach ([Str::uuid()->toString(), 'junk-id'] as $userId) {
            $admin->postJson('/api/admin/push-templates/send-test', [
                'user_id' => $userId, 'title' => 'Hi', 'body' => 'There',
            ])->assertNotFound()->assertJsonPath('message', 'User not found.');
        }
        // Missing recipient is still a validation error.
        $admin->postJson('/api/admin/push-templates/send-test', ['title' => 'Hi'])
            ->assertStatus(422)->assertJsonValidationErrors(['user_id']);
        Queue::assertNothingPushed();
    }

    // Step 342: revenue settlement / payouts --------------------------

    public function test_admin_reject_and_cancel_settle_to_cancelled(): void
    {
        $admin = $this->actingAs($this->makeUser('admin'), 'sanctum');

        $rejected = Payout::factory()->create(['status' => PayoutStatus::Pending]);
        $admin->postJson("/api/admin/settlements/{$rejected->id}/reject", ['notes' => 'Bad bank details'])
            ->assertOk();
        $this->assertSame(PayoutStatus::Cancelled, $rejected->fresh()->status);
        $this->assertSame('Bad bank details', $rejected->fresh()->failure_reason);

        $cancelled = Payout::factory()->create(['status' => PayoutStatus::Calculated]);
        $admin->postJson("/api/admin/settlements/{$cancelled->id}/cancel")->assertOk();
        $this->assertSame(PayoutStatus::Cancelled, $cancelled->fresh()->status);
    }

    public function test_admin_fail_and_terminal_transitions_are_guarded(): void
    {
        $admin = $this->actingAs($this->makeUser('admin'), 'sanctum');

        $processing = Payout::factory()->create(['status' => PayoutStatus::Processing]);
        $admin->postJson("/api/admin/settlements/{$processing->id}/fail", ['notes' => 'Gateway timeout'])
            ->assertOk();
        $fresh = $processing->fresh();
        $this->assertSame(PayoutStatus::Failed, $fresh->status);
        $this->assertSame(1, $fresh->retry_count);
        $this->assertNotNull($fresh->next_retry_at);

        // Completed money cannot be rejected/failed after the fact.
        $completed = Payout::factory()->create(['status' => PayoutStatus::Completed]);
        $admin->postJson("/api/admin/settlements/{$completed->id}/reject")->assertStatus(422);
        $admin->postJson("/api/admin/settlements/{$completed->id}/fail")->assertStatus(422);
        $this->assertSame(PayoutStatus::Completed, $completed->fresh()->status);

        // Non-admin cannot reject an existing settlement.
        $pending = Payout::factory()->create(['status' => PayoutStatus::Pending]);
        $this->actingAs($this->makeUser('organizer'), 'sanctum')
            ->postJson("/api/admin/settlements/{$pending->id}/reject")->assertForbidden();
        $this->assertSame(PayoutStatus::Pending, $pending->fresh()->status);
    }

    // Step 343: compliance --------------------------------------------

    public function test_compliance_export_rejects_pdf_and_inverted_ranges(): void
    {
        $admin = $this->actingAs($this->makeUser('admin'), 'sanctum');

        // Audit export streams CSV/JSON only; PDF is never faked.
        $admin->getJson('/api/admin/compliance/audit-logs/export?format=pdf')
            ->assertStatus(422)->assertJsonValidationErrors(['format']);
        $admin->getJson('/api/admin/compliance/audit-logs?status=banana')
            ->assertStatus(422)->assertJsonValidationErrors(['status']);
        $admin->getJson('/api/admin/compliance/audit-logs?classification=banana')
            ->assertStatus(422)->assertJsonValidationErrors(['classification']);

        // Inverted range is 422 under every accepted spelling.
        foreach (['from=2026-02-01&to=2026-01-01',
            'start_date=2026-02-01&end_date=2026-01-01',
            'startDate=2026-02-01&endDate=2026-01-01'] as $query) {
            $admin->getJson("/api/admin/compliance/audit-logs?{$query}")->assertStatus(422);
            $admin->getJson("/api/admin/compliance/audit-logs/export?format=csv&{$query}")
                ->assertStatus(422);
        }
        // A one-sided range is still valid.
        $admin->getJson('/api/admin/compliance/audit-logs?from=2026-02-01')->assertOk();
        $admin->getJson('/api/admin/compliance/audit-logs?to=2026-01-01')->assertOk();
    }

    public function test_compliance_report_generate_csv_only_and_validated(): void
    {
        $admin = $this->actingAs($this->makeUser('admin'), 'sanctum');

        // Reports are CSV-only: asking for PDF/JSON is a 422, and no
        // generation row is created for the rejected request.
        foreach (['pdf', 'json'] as $format) {
            $admin->postJson('/api/admin/compliance/reports/generate', [
                'reportType' => 'payment_audit',
                'startDate' => '2026-01-01', 'endDate' => '2026-01-31',
                'format' => $format,
            ])->assertStatus(422)->assertJsonValidationErrors(['format']);
        }
        $this->assertDatabaseCount('compliance_report_generations', 0);

        $admin->postJson('/api/admin/compliance/reports/generate', [])
            ->assertStatus(422);
        $admin->postJson('/api/admin/compliance/reports/generate', [
            'reportCode' => 'not_a_report', 'filters' => [],
        ])->assertStatus(422)->assertJsonValidationErrors(['reportCode']);
        $admin->postJson('/api/admin/compliance/reports/generate', [
            'reportType' => 'payment_audit',
            'startDate' => '2026-02-01', 'endDate' => '2026-01-01', 'format' => 'csv',
        ])->assertStatus(422);
        $this->assertDatabaseCount('compliance_report_generations', 0);
    }

    // Step 344: offline sync (this device only) -----------------------

    private function makeDevice(User $user): PushNotificationDevice
    {
        return PushNotificationDevice::create([
            'user_id' => $user->id,
            'token' => strtolower(bin2hex(random_bytes(32))),
            'provider' => 'web',
            'device_type' => 'web',
            'offline_enabled' => true,
        ]);
    }

    public function test_offline_status_other_users_device_is_indistinguishable_404(): void
    {
        $owner = $this->makeUser();
        $device = $this->makeDevice($owner);
        $token = $device->getDecryptedToken();

        // Another user toggling this device gets the same 404 as a
        // token that does not exist, and nothing changes.
        $stranger = $this->actingAs($this->makeUser(), 'sanctum');
        $stranger->patchJson("/api/notifications/device-tokens/{$token}/offline-status", [
            'offline_enabled' => false,
        ])->assertNotFound();
        $stranger->patchJson('/api/notifications/device-tokens/'.str_repeat('ab', 32).'/offline-status', [
            'offline_enabled' => false,
        ])->assertNotFound();
        $this->assertTrue((bool) $device->fresh()->offline_enabled);

        // Missing flag is a validation error for the owner too.
        $this->actingAs($owner, 'sanctum')
            ->patchJson("/api/notifications/device-tokens/{$token}/offline-status", [])
            ->assertStatus(422)->assertJsonValidationErrors(['offline_enabled']);
    }

    public function test_offline_status_disable_issues_no_secret_enable_does(): void
    {
        $owner = $this->makeUser();
        $device = $this->makeDevice($owner);
        $token = $device->getDecryptedToken();
        $asOwner = $this->actingAs($owner, 'sanctum');

        $disabled = $asOwner->patchJson("/api/notifications/device-tokens/{$token}/offline-status", [
            'offline_enabled' => false,
        ])->assertOk()->assertJsonPath('offline_enabled', false);
        $disabled->assertJsonMissingPath('deviceSecret');

        $enabled = $asOwner->patchJson("/api/notifications/device-tokens/{$token}/offline-status", [
            'offline_enabled' => true,
        ])->assertOk()->assertJsonPath('offline_enabled', true);
        $this->assertIsString($enabled->json('deviceSecret'));
        $this->assertNotSame('', $enabled->json('deviceSecret'));
    }

    // Step 345: payment (no Stripe Connect) ---------------------------

    public function test_payment_settings_is_read_only_no_connect_endpoint(): void
    {
        $organizer = $this->actingAs($this->makeUser('organizer'), 'sanctum');

        $organizer->getJson('/api/organizer/payment-settings')->assertOk();
        // No Stripe-Connect-style write/connect surface exists.
        $organizer->postJson('/api/organizer/payment-settings', ['connected' => true])
            ->assertStatus(405);
        $organizer->patchJson('/api/organizer/payment-settings', ['connected' => true])
            ->assertStatus(405);
        $organizer->postJson('/api/organizer/payment-settings/connect')->assertNotFound();
    }

    public function test_saved_method_default_moves_and_delete_promotes_sibling(): void
    {
        // One default per (user, gateway): both methods are Paystack.
        $user = $this->makeUser();
        $first = $user->paymentMethods()->create([
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'ps_341_first', 'brand' => 'Visa',
            'last_four' => '4242', 'exp_month' => 12, 'exp_year' => 2029,
            'is_default' => true,
        ]);
        $second = $user->paymentMethods()->create([
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'ps_341_second', 'brand' => 'Mastercard',
            'last_four' => '1111', 'exp_month' => 6, 'exp_year' => 2030,
            'is_default' => false,
        ]);
        $asUser = $this->actingAs($user, 'sanctum');

        $asUser->postJson("/api/user/payment-methods/{$second->id}/set-default")->assertOk();
        $this->assertFalse((bool) $first->fresh()->is_default);
        $this->assertTrue((bool) $second->fresh()->is_default);
        $asUser->getJson('/api/user/payment-methods')->assertOk()
            ->assertJsonCount(2, 'data');

        // Removing the default promotes the remaining method instead
        // of leaving the user with no default.
        $asUser->deleteJson("/api/user/payment-methods/{$second->id}")->assertNoContent();
        $this->assertTrue((bool) $first->fresh()->is_default);
    }
}

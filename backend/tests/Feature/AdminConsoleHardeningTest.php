<?php

namespace Tests\Feature;

use App\Features\admin\Models\AdminSettings;
use App\Features\admin\Support\PlatformSettings;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Compliance\Services\AuditLogService;
use App\Features\Compliance\Services\ExportService;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Database\Seeders\AdminSettingsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;

/**
 * Regression suite for the admin-console audit findings:
 * bearer auth, superadmin definition, maker-checker, audit
 * classification/visibility, settings consumers, event side
 * effects, truthful metrics, pagination/UUID/CSV/ESCAPE guards.
 */
class AdminConsoleHardeningTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;
    private User $superAdmin;
    private User $superAdmin2;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'superadmin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        $this->admin = $this->makeUser('admin');
        $this->superAdmin = $this->makeUser('superadmin');
        $this->superAdmin2 = $this->makeUser('superadmin');
    }

    private function makeUser(string $role): User
    {
        $user = User::factory()->create([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ]);
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user;
    }

    private function loginToken(User $user): string
    {
        return $this->postJson('/api/auth/login', [
            'email' => $user->email,
            'password' => 'password123',
        ])->assertOk()->json('token');
    }

    private function as(User $user)
    {
        // actingAs switches the guard cleanly between requests in
        // one test; the real-login-token path is covered separately.
        return $this->actingAs($user, 'sanctum');
    }

    // ── Auth ───────────────────────────────────────────────────────

    public function test_real_login_token_reaches_admin_console(): void
    {
        $token = $this->loginToken($this->admin);

        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/admin/dashboard')->assertOk();
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/admin/users')->assertOk();
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/admin/settings')->assertOk();
    }

    public function test_suspended_account_token_is_rejected_everywhere(): void
    {
        $token = $this->loginToken($this->admin);
        $this->admin->forceFill(['status' => 'suspended'])->save();

        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/admin/dashboard')->assertStatus(403);
        $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/auth/me')->assertStatus(403);
    }

    public function test_patch_suspend_revokes_sessions(): void
    {
        $target = $this->makeUser('attendee');
        $token = $this->loginToken($target);

        $this->as($this->admin)->patchJson("/api/admin/users/{$target->id}", ['status' => 'suspended'])
            ->assertOk();

        // Session revoked by the suspend: 401 (revoked) or 403
        // (inactive account) are both correct rejections.
        $status = $this->withHeader('Authorization', 'Bearer '.$token)
            ->getJson('/api/auth/me')->status();
        $this->assertContains($status, [401, 403]);
    }

    // ── Superadmin definition / audit permission decoupling ───────

    public function test_audit_permission_alone_is_not_admin_or_superadmin(): void
    {
        $permission = Permission::firstOrCreate(
            ['name' => 'audit.view_restricted'],
            ['description' => 'x', 'group' => 'audit', 'riskLevel' => 'high']
        );
        $auditor = $this->makeUser('attendee');
        $auditor->permissions()->attach($permission->id);

        $this->assertFalse($auditor->fresh()->isAdmin());
        $this->assertFalse($auditor->fresh()->isSuperAdmin());
        $this->assertTrue($auditor->fresh()->canViewRestrictedAudit());
        $this->as($auditor)->getJson('/api/admin/dashboard')->assertStatus(403);
    }

    public function test_superadmin_is_admin_everywhere(): void
    {
        $this->assertTrue($this->superAdmin->isAdmin());
        $this->assertTrue($this->superAdmin->hasRole('admin'));
        $this->as($this->superAdmin)->getJson('/api/admin/dashboard')->assertOk();
        $this->as($this->superAdmin)->postJson('/api/admin/compliance/audit-logs/bulk-tag', [
            'logIds' => [], 'tag' => 'reviewed',
        ])->assertStatus(422); // validation, not 403
    }

    public function test_plain_admin_cannot_mint_superadmin_role(): void
    {
        Role::where('name', 'superadmin')->delete();

        $this->as($this->admin)->postJson('/api/admin/roles', ['name' => 'SuperAdmin'])
            ->assertStatus(422);
        $this->as($this->admin)->postJson('/api/admin/roles', ['name' => 'super_admin'])
            ->assertStatus(422);

        $role = Role::create(['name' => 'moderator', 'isSystemRole' => false]);
        $this->as($this->admin)->putJson("/api/admin/roles/{$role->id}", ['name' => 'superadmin'])
            ->assertStatus(422);
        $this->assertSame('moderator', $role->fresh()->name);
    }

    public function test_plain_admin_cannot_grant_admin_via_patch_or_assign(): void
    {
        $target = $this->makeUser('attendee');

        $this->as($this->admin)->patchJson("/api/admin/users/{$target->id}", ['role' => 'admin'])
            ->assertStatus(403);
        $this->assertFalse($target->fresh()->isAdmin());

        $adminRoleId = Role::where('name', 'admin')->value('id');
        $this->as($this->admin)->postJson('/api/admin/roles/assign', [
            'userIds' => [$target->id], 'roleId' => $adminRoleId,
        ])->assertStatus(403);
        $this->assertFalse($target->fresh()->isAdmin());
    }

    public function test_superadmin_role_grant_is_maker_checker(): void
    {
        $target = $this->makeUser('attendee');

        $pending = $this->as($this->superAdmin)
            ->patchJson("/api/admin/users/{$target->id}", ['role' => 'admin'])
            ->assertStatus(202)->assertJsonPath('requires_second_approval', true);
        $this->assertFalse($target->fresh()->isAdmin());

        $requestId = $pending->json('requests.0.id');
        // Maker and plain admin cannot approve; second superadmin can.
        $this->as($this->superAdmin)->postJson("/api/admin/roles/requests/{$requestId}/approve")
            ->assertStatus(403);
        $this->as($this->admin)->postJson("/api/admin/roles/requests/{$requestId}/approve")
            ->assertStatus(403);
        $this->as($this->superAdmin2)->postJson("/api/admin/roles/requests/{$requestId}/approve")
            ->assertOk();
        $this->assertTrue($target->fresh()->isAdmin());
    }

    public function test_last_superadmin_cannot_be_demoted(): void
    {
        $this->superAdmin2->forceFill(['status' => 'suspended'])->save();

        $this->as($this->superAdmin)->patchJson("/api/admin/users/{$this->superAdmin->id}", ['role' => 'attendee'])
            ->assertStatus(422); // self-change blocked
        // Guard itself: with the only other superadmin suspended,
        // stripping this account would lock the platform out.
        $this->assertNotNull(
            \App\Features\admin\Support\AdminGuard::lockoutError($this->superAdmin)
        );
    }

    public function test_plain_admin_cannot_grant_audit_permission(): void
    {
        $permission = Permission::firstOrCreate(
            ['name' => 'audit.view_restricted'],
            ['description' => 'x', 'group' => 'audit', 'riskLevel' => 'high']
        );
        $target = $this->makeUser('attendee');

        $this->as($this->admin)->postJson('/api/admin/permissions/update', [
            'userId' => $target->id,
            'permissionIds' => [$permission->id],
            'action' => 'grant',
            'confirmHighRisk' => true,
        ])->assertStatus(403);
        $this->assertFalse($target->fresh()->canViewRestrictedAudit());
    }

    // ── Audit classification / visibility ─────────────────────────

    public function test_sensitive_actions_are_classified_and_hidden_from_plain_admin(): void
    {
        $service = app(AuditLogService::class);
        $service->log('role_assigned', 'user', $this->admin->id, [], $this->superAdmin->id);
        $service->log('admin_users_search', 'user', $this->admin->id, ['search' => 'x'], $this->admin->id);
        $service->log('event_created', 'event', '1', [], $this->admin->id);

        $this->assertDatabaseHas('audit_logs', [
            'action' => 'role_assigned', 'compliance_classification' => 'restricted',
        ]);
        $this->assertDatabaseHas('audit_logs', [
            'action' => 'admin_users_search', 'compliance_classification' => 'confidential',
        ]);

        $plain = $this->as($this->admin)->getJson('/api/admin/audit-logs')->assertOk();
        $actions = collect($plain->json('data'))->pluck('action');
        $this->assertNotContains('role_assigned', $actions);
        $this->assertNotContains('admin_users_search', $actions);

        $super = $this->as($this->superAdmin)->getJson('/api/admin/audit-logs')->assertOk();
        $this->assertContains('role_assigned', collect($super->json('data'))->pluck('action'));

        // Legacy list endpoint is visibility-scoped too.
        $legacy = $this->as($this->admin)->getJson('/api/admin/audit-log/list')->assertOk();
        $this->assertNotContains('role_assigned', collect($legacy->json('logs'))->pluck('action'));
    }

    public function test_dashboard_alerts_hide_restricted_audit_failures(): void
    {
        AuditLog::create([
            'action' => 'role_assigned', 'target_type' => 'user',
            'target_id' => $this->admin->id, 'user_id' => $this->superAdmin->id,
            'status' => 'failure', 'compliance_classification' => 'restricted',
            'description' => 'secret failure',
        ]);

        $plain = $this->as($this->admin)->getJson('/api/admin/dashboard/alerts')->assertOk();
        $this->assertStringNotContainsString('secret failure', $plain->content());

        $super = $this->as($this->superAdmin)->getJson('/api/admin/dashboard/alerts')->assertOk();
        $this->assertStringContainsString('secret failure', $super->content());
    }

    public function test_csv_export_guards_formula_injection(): void
    {
        $csv = app(ExportService::class)->export([[
            'id' => '1', 'user_id' => '2', 'action' => '=cmd|calc',
            'target_type' => 'event', 'target_id' => '3',
            'target_name' => '@SUM(1+1)', 'status' => 'success',
            'compliance_classification' => 'internal',
            'ip_address' => '127.0.0.1', 'created_at' => now(),
        ]], 'csv');

        $this->assertStringContainsString("'=cmd|calc", $csv);
        $this->assertStringContainsString("'@SUM(1+1)", $csv);
    }

    // ── Settings consumers ────────────────────────────────────────

    public function test_maintenance_mode_blocks_non_admins_only(): void
    {
        (new AdminSettingsSeeder)->run();
        AdminSettings::byKey('platform.maintenance_mode')->first()
            ->forceFill(['setting_value' => true])->save();
        PlatformSettings::forget('platform.maintenance_mode');

        $this->getJson('/api/events')->assertStatus(503);
        $attendee = $this->makeUser('attendee');
        $this->as($attendee)->getJson('/api/auth/me')->assertStatus(503);
        $this->as($this->admin)->getJson('/api/admin/dashboard')->assertOk();
        // Login stays reachable so admins can sign in and disable it.
        $this->postJson('/api/auth/login', [
            'email' => $this->admin->email, 'password' => 'password123',
        ])->assertOk();
    }

    public function test_settings_semantic_validation(): void
    {
        (new AdminSettingsSeeder)->run();

        $this->as($this->admin)->putJson('/api/admin/settings/payments.platform_commission_percentage', ['settingValue' => 101])
            ->assertStatus(422);
        $this->as($this->admin)->putJson('/api/admin/settings/fraud.review_threshold', ['settingValue' => 80])
            ->assertStatus(422); // review >= auto-block (70)
        $this->as($this->admin)->putJson('/api/admin/settings/payments.default_currency', ['settingValue' => 'naira'])
            ->assertStatus(422);
        $this->as($this->admin)->putJson('/api/admin/settings/platform.support_email', ['settingValue' => 'not-an-email'])
            ->assertStatus(422);
    }

    public function test_fraud_thresholds_and_commission_come_from_settings(): void
    {
        (new AdminSettingsSeeder)->run();
        $this->assertSame('review', FraudEvent::decisionForScore(50));
        $this->assertSame('block', FraudEvent::decisionForScore(75));

        AdminSettings::byKey('fraud.review_threshold')->first()
            ->forceFill(['setting_value' => 60])->save();
        PlatformSettings::forget('fraud.review_threshold');
        $this->assertSame('approve', FraudEvent::decisionForScore(50));

        $policy = SettlementPolicy::factory()->create(['platform_commission_percentage' => 0]);
        AdminSettings::byKey('payments.platform_commission_percentage')->first()
            ->forceFill(['setting_value' => 25])->save();
        PlatformSettings::forget('payments.platform_commission_percentage');
        $this->assertSame('250.00', $policy->calculatePlatformFee(1000));
    }

    public function test_email_master_switch_gates_sends(): void
    {
        (new AdminSettingsSeeder)->run();
        AdminSettings::byKey('notifications.email_enabled')->first()
            ->forceFill(['setting_value' => false])->save();
        PlatformSettings::forget('notifications.email_enabled');

        // The mailer cancels a send when a MessageSending listener
        // returns false via Event::until — assert that contract.
        $event = new \Illuminate\Mail\Events\MessageSending(
            new \Symfony\Component\Mime\Email()
        );
        $this->assertFalse(\Illuminate\Support\Facades\Event::until($event));
    }

    // ── Events ────────────────────────────────────────────────────

    public function test_unflag_restores_draft_not_published(): void
    {
        $event = Event::factory()->create(['status' => 'draft']);

        $this->as($this->admin)->postJson("/api/admin/events/{$event->id}/flag", ['reason' => 'check'])
            ->assertOk()->assertJsonPath('data.status', 'flagged');
        $this->as($this->admin)->postJson("/api/admin/events/{$event->id}/unflag", ['reason' => 'ok'])
            ->assertOk()->assertJsonPath('data.status', 'draft');

        $this->as($this->admin)->postJson("/api/admin/events/{$event->id}/approve", [])
            ->assertOk()->assertJsonPath('data.status', 'published');
    }

    public function test_cancel_with_sales_is_maker_checker_and_refunds(): void
    {
        Queue::fake();
        $event = Event::factory()->create(['status' => 'published']);
        $buyer = $this->makeUser('attendee');
        $order = Order::factory()->create([
            'event_id' => $event->id, 'user_id' => $buyer->id,
            'status' => 'completed', 'total_amount' => 5000, 'currency' => 'NGN',
        ]);
        $ticket = Ticket::factory()->create([
            'event_id' => $event->id, 'order_id' => $order->id,
            'user_id' => $buyer->id, 'status' => 'valid',
            'attendee_email' => $buyer->email,
        ]);

        $pending = $this->as($this->admin)
            ->postJson("/api/admin/events/{$event->id}/cancel", ['reason' => 'venue lost'])
            ->assertStatus(202)->assertJsonPath('requires_second_approval', true);
        $this->assertSame('published', $event->fresh()->status);
        $this->assertSame('valid', $ticket->fresh()->status);

        $checker = $this->makeUser('admin');
        $this->as($checker)
            ->postJson('/api/admin/approvals/'.$pending->json('approval.id').'/approve')
            ->assertOk()
            ->assertJsonPath('result.tickets_voided', 1)
            ->assertJsonPath('result.refunds_queued', 1);

        $this->assertSame('cancelled', $event->fresh()->status);
        $this->assertSame('void', $ticket->fresh()->status);
        $this->assertDatabaseHas('refund_requests', [
            'ticket_id' => $ticket->id,
            'reason' => 'event_cancelled',
            'status' => 'approved',
        ]);
        $this->assertDatabaseHas('notifications', [
            'user_id' => $buyer->id, 'type' => 'event_cancelled',
        ]);
    }

    // ── Metrics / reconciliation ──────────────────────────────────

    public function test_dashboard_quick_stats_are_real(): void
    {
        Payout::factory()->create([
            'status' => 'pending', 'payout_amount' => 1234.50, 'currency' => 'NGN',
        ]);
        Payment::factory()->create(['status' => 'charged_back', 'amount' => 100]);

        $response = $this->as($this->admin)->getJson('/api/admin/dashboard')->assertOk();
        $this->assertEquals(1234.50, $response->json('quickStats.pending_payouts'));
        $this->assertSame(1, $response->json('quickStats.open_disputes'));
    }

    public function test_reconciliation_honours_filters_and_currencies(): void
    {
        Payment::factory()->create(['status' => 'success', 'amount' => 1000, 'currency' => 'NGN', 'payment_method' => 'card']);
        Payment::factory()->create(['status' => 'success', 'amount' => 50, 'currency' => 'USD', 'payment_method' => 'card']);
        Payment::factory()->create(['status' => 'failed', 'amount' => 700, 'currency' => 'NGN', 'payment_method' => 'ussd']);

        $response = $this->as($this->admin)
            ->getJson('/api/admin/payments/reconciliation?status=success')
            ->assertOk();
        $this->assertSame('1000.00', $response->json('report.byStatus.success.gross'));
        $this->assertSame('50.00', $response->json('report.byCurrency.USD.success.gross'));
        $this->assertNull($response->json('report.byStatus.failed'));
    }

    // ── Guards: pagination / UUID / search ────────────────────────

    public function test_fake_ids_are_404_not_500(): void
    {
        $this->as($this->admin)->getJson('/api/admin/tickets/not-a-uuid')->assertStatus(404);
        $this->as($this->admin)->getJson('/api/admin/roles/not-a-number')->assertStatus(404);
        $this->as($this->admin)->getJson('/api/admin/users/not-a-uuid')->assertStatus(404);
        $this->as($this->admin)->postJson('/api/admin/approvals/not-a-uuid/approve')->assertStatus(404);
        $this->as($this->admin)->postJson('/api/admin/roles/assign', [
            'userIds' => ['not-a-uuid'],
            'roleId' => Role::where('name', 'attendee')->value('id'),
        ])->assertStatus(400);
    }

    public function test_pagination_is_bounded(): void
    {
        $this->as($this->admin)->getJson('/api/admin/tickets?per_page=100000')
            ->assertStatus(422);
        $this->as($this->admin)->getJson('/api/admin/roles/requests?limit=100000')
            ->assertStatus(422);
        $this->as($this->admin)->getJson('/api/admin/approvals?per_page=100000')
            ->assertStatus(422);
    }

    public function test_search_wildcards_are_literal(): void
    {
        $this->makeUser('attendee')->forceFill(['name' => '100%_ legit'])->save();
        User::factory()->create(['name' => '1000 legit', 'status' => 'active']);

        $response = $this->as($this->admin)
            ->getJson('/api/admin/users?search='.urlencode('100%_'))
            ->assertOk();
        $this->assertSame(1, $response->json('total'));
    }

    public function test_refund_self_approve_is_blocked(): void
    {
        $refund = \App\Features\Refunds\Models\RefundRequest::factory()->create([
            'user_id' => $this->admin->id, 'status' => 'pending',
        ]);

        $this->as($this->admin)->putJson("/api/admin/refunds/{$refund->id}/approve", [])
            ->assertStatus(403);
    }

    public function test_role_delete_is_maker_checker(): void
    {
        $role = Role::create(['name' => 'moderator', 'isSystemRole' => false]);
        $holder = $this->makeUser('attendee');
        $holder->roles()->attach($role->id);

        $pending = $this->as($this->admin)->deleteJson("/api/admin/roles/{$role->id}")
            ->assertStatus(202)->assertJsonPath('requires_second_approval', true);
        $this->assertNotNull(Role::find($role->id));

        $checker = $this->makeUser('admin');
        $this->as($checker)
            ->postJson('/api/admin/approvals/'.$pending->json('approval.id').'/approve')
            ->assertOk();
        $this->assertNull(Role::find($role->id));
        $this->assertDatabaseHas('audit_logs', ['action' => 'role_deleted']);
    }

    // ── Admin payments: currency / success-only gross / refund request ──

    public function test_reconciliation_by_method_and_chart_are_success_only_per_currency(): void
    {
        Payment::factory()->create(['status' => 'success', 'amount' => 1000, 'currency' => 'NGN', 'payment_method' => 'card', 'refunded_amount' => 0]);
        Payment::factory()->create(['status' => 'refunded', 'amount' => 400, 'currency' => 'NGN', 'payment_method' => 'card', 'refunded_amount' => 400]);
        Payment::factory()->create(['status' => 'failed', 'amount' => 700, 'currency' => 'NGN', 'payment_method' => 'card']);
        Payment::factory()->create(['status' => 'pending', 'amount' => 900, 'currency' => 'NGN', 'payment_method' => 'ussd']);
        Payment::factory()->create(['status' => 'success', 'amount' => 50, 'currency' => 'USD', 'payment_method' => 'card', 'refunded_amount' => 0]);

        $response = $this->as($this->admin)->getJson('/api/admin/payments/reconciliation')->assertOk();

        // byCurrency carries every currency, never summed together.
        $this->assertSame('1000.00', $response->json('report.byCurrency.NGN.success.gross'));
        $this->assertSame('50.00', $response->json('report.byCurrency.USD.success.gross'));
        $this->assertSame('400.00', $response->json('report.byCurrency.NGN.refunded.refunded'));

        $byMethod = collect($response->json('report.byMethod'));
        $ngnCard = $byMethod->firstWhere(fn ($r) => $r['currency'] === 'NGN' && $r['paymentMethod'] === 'card');
        // 1000 success + 400 refunded; the 700 failed attempt is excluded.
        $this->assertSame('1400.00', $ngnCard['gross']);
        $this->assertSame('400.00', $ngnCard['refunded']);
        $this->assertSame(2, $ngnCard['count']);
        $this->assertNull($byMethod->firstWhere('paymentMethod', 'ussd'), 'pending-only method must not appear');
        $usdCard = $byMethod->firstWhere(fn ($r) => $r['currency'] === 'USD');
        $this->assertSame('50.00', $usdCard['gross']);

        $chartStatuses = collect($response->json('chart'))->pluck('status')->unique()->all();
        $this->assertNotContains('failed', $chartStatuses);
        $this->assertNotContains('pending', $chartStatuses);
        $this->assertContains('refunded', $chartStatuses);
    }

    public function test_admin_payments_invalid_status_and_date_range_are_422(): void
    {
        $this->as($this->admin)->getJson('/api/admin/payments/reconciliation?status=completed')
            ->assertStatus(422)->assertJsonValidationErrors('status');
        $this->as($this->admin)->getJson('/api/admin/payments?status=nope')
            ->assertStatus(422)->assertJsonValidationErrors('status');
        $this->as($this->admin)->getJson('/api/admin/payments/reconciliation?date_from=2026-02-01&date_to=2026-01-01')
            ->assertStatus(422)->assertJsonValidationErrors('date_to');
        // Every real enum value is accepted.
        foreach (\App\Features\Payment\Enums\PaymentStatus::cases() as $case) {
            $this->as($this->admin)->getJson('/api/admin/payments?status='.$case->value)->assertOk();
        }
    }

    public function test_admin_payments_search_is_case_insensitive_and_trimmed(): void
    {
        Payment::factory()->create([
            'status' => 'success', 'gateway_reference' => 'REF-ABC-123',
            'customer_email' => 'Amina.Buyer@Example.com',
        ]);
        Payment::factory()->create(['status' => 'success', 'gateway_reference' => 'OTHER-9', 'customer_email' => 'x@y.z']);

        $this->as($this->admin)->getJson('/api/admin/payments?search='.urlencode('  ref-abc '))
            ->assertOk()->assertJsonPath('total', 1);
        $this->as($this->admin)->getJson('/api/admin/payments?search='.urlencode('AMINA.BUYER@example'))
            ->assertOk()->assertJsonPath('total', 1);
    }

    public function test_admin_payment_resource_exposes_pending_refund_request_amount(): void
    {
        $payment = Payment::factory()->create(['status' => 'success', 'amount' => 5000, 'currency' => 'NGN']);
        $older = \App\Features\Refunds\Models\RefundRequest::factory()->create([
            'status' => 'pending', 'payment_id' => $payment->id,
            'refund_amount' => 1000, 'requested_amount' => 1000, 'currency' => 'NGN',
            'reason' => 'duplicate_purchase', 'created_at' => now()->subDay(),
        ]);
        $latest = \App\Features\Refunds\Models\RefundRequest::factory()->create([
            'status' => 'pending', 'payment_id' => $payment->id,
            'refund_amount' => 1500.50, 'requested_amount' => 1500.50, 'currency' => 'NGN',
            'reason' => 'event_cancelled', 'created_at' => now(),
        ]);
        $plain = Payment::factory()->create(['status' => 'success', 'amount' => 200]);

        $response = $this->as($this->admin)->getJson('/api/admin/payments/reconciliation')->assertOk();
        $byId = collect($response->json('data'))->keyBy('id');
        $row = $byId[(string) $payment->id];
        $this->assertSame($latest->id, $row['pendingRefundRequestId']);
        // The REQUEST amount (partial), not the full 5000 payment.
        $this->assertSame('1500.50', $row['pendingRefundAmount']);
        $this->assertSame('NGN', $row['pendingRefundCurrency']);
        $this->assertSame('event_cancelled', $row['pendingRefundReason']);
        $this->assertSame(2, $row['pendingRefundCount']);
        $this->assertNull($byId[(string) $plain->id]['pendingRefundRequestId']);
        $this->assertSame(0, $byId[(string) $plain->id]['pendingRefundCount']);
    }
}

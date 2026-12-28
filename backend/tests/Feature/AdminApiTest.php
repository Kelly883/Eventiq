<?php

namespace Tests\Feature;

use App\Features\admin\Models\AdminSettings;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Compliance\Services\AuditLogService;
use App\Models\AuditLog;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Database\Seeders\AdminSettingsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

class AdminApiTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;
    private string $adminToken;
    private string $regularToken;

    protected function setUp(): void
    {
        parent::setUp();
        $adminRole = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        Role::firstOrCreate(['name' => 'attendee'], ['description' => 'Attendee', 'isSystemRole' => true]);

        // Deterministic name/email: Faker values containing "ada" (e.g. Adam)
        // would collide with the search=Ada assertion below (~2% flake).
        $this->admin = User::factory()->create(['role' => 'admin', 'role_id' => $adminRole->id, 'status' => 'active', 'name' => 'Root Admin', 'email' => 'root-admin@example.test']);
        $this->adminToken = $this->admin->createToken('admin')->plainTextToken;
        $regular = User::factory()->create(['role' => 'attendee', 'status' => 'active', 'name' => 'Regular User', 'email' => 'regular-user@example.test']);
        $this->regularToken = $regular->createToken('regular')->plainTextToken;
    }

    private function asAdmin()
    {
        return $this->actingAs($this->admin, 'sanctum');
    }

    // ── Users ──────────────────────────────────────────────────────────

    public function test_users_list_returns_real_envelope_without_2fa_secrets(): void
    {
        $user = User::factory()->create(['role' => 'attendee', 'status' => 'active', 'name' => 'Ada Lovelace', 'email' => 'ada-lovelace@example.test']);
        $user->enableTwoFactor('super-secret', ['code-1']);

        $response = $this->asAdmin()->getJson('/api/admin/users?search=Ada');

        $response->assertOk()
            ->assertJsonStructure(['data', 'currentPage', 'lastPage', 'perPage', 'total'])
            ->assertJsonPath('total', 1)
            ->assertJsonPath('data.0.name', 'Ada Lovelace')
            ->assertJsonPath('data.0.role', 'attendee')
            ->assertJsonPath('data.0.twoFactorEnabled', true);
        $this->assertStringNotContainsString('super-secret', $response->content());
        $this->assertStringNotContainsString('two_factor_secret', $response->content());
        $this->assertStringNotContainsString('twoFactorSecret', $response->content());
    }

    public function test_users_list_forbidden_for_non_admin(): void
    {
        $this->withHeader('Authorization', 'Bearer '.$this->regularToken)
            ->getJson('/api/admin/users')->assertStatus(403);
    }

    public function test_suspend_and_unsuspend_user_with_audit(): void
    {
        $target = User::factory()->create(['role' => 'attendee', 'status' => 'active']);

        $this->asAdmin()->postJson("/api/admin/users/{$target->id}/suspend", ['reason' => 'Chargeback abuse'])
            ->assertOk()
            ->assertJsonPath('data.status', 'suspended')
            ->assertJsonPath('data.suspensionReason', 'Chargeback abuse')
            ->assertJsonPath('data.suspendedBy', $this->admin->id);

        $this->assertDatabaseHas('audit_logs', ['action' => 'user_suspended', 'target_id' => $target->id]);
        $this->assertSame(1, AuditLog::byAction('user_suspended')->recent(7)->count());

        $this->asAdmin()->postJson("/api/admin/users/{$target->id}/unsuspend")
            ->assertOk()
            ->assertJsonPath('data.status', 'active')
            ->assertJsonPath('data.suspensionReason', null);
        $this->assertDatabaseHas('audit_logs', ['action' => 'user_unsuspended', 'target_id' => $target->id]);
    }

    public function test_cannot_suspend_self_or_admin(): void
    {
        $this->asAdmin()->postJson("/api/admin/users/{$this->admin->id}/suspend", ['reason' => 'x'])
            ->assertStatus(422);

        $otherAdmin = User::factory()->create(['role' => 'admin', 'status' => 'active']);
        $this->asAdmin()->postJson("/api/admin/users/{$otherAdmin->id}/suspend", ['reason' => 'x'])
            ->assertStatus(422);
    }

    public function test_update_user_role_syncs_column_and_pivot(): void
    {
        $target = User::factory()->create(['role' => 'attendee', 'status' => 'active']);

        $this->asAdmin()->patchJson("/api/admin/users/{$target->id}", ['role' => 'organizer'])
            ->assertOk()->assertJsonPath('data.role', 'organizer');

        $target->refresh();
        $this->assertSame('organizer', $target->role);
        $this->assertTrue($target->hasRole('organizer'));
        $this->assertDatabaseHas('audit_logs', ['action' => 'admin_user_updated', 'target_id' => $target->id]);
    }

    public function test_role_and_2fa_fields_are_not_mass_assignable(): void
    {
        $user = User::create([
            'name' => 'Mallory',
            'email' => 'mallory@example.com',
            'passwordHash' => bcrypt('password'),
            'role' => 'admin',
            'status' => 'active',
            'two_factor_secret' => 'injected',
        ]);

        $this->assertNotSame('admin', $user->fresh()->role);
        $this->assertNull($user->fresh()->two_factor_secret);
        $this->assertArrayNotHasKey('two_factor_secret', $user->fresh()->toArray());
    }

    public function test_is_admin_via_role_column_and_scopes(): void
    {
        $columnAdmin = User::factory()->create(['role' => 'admin', 'status' => 'active']);
        $suspended = User::factory()->create(['role' => 'attendee', 'status' => 'suspended']);

        $this->assertTrue($columnAdmin->isAdmin());
        $this->assertTrue(User::admins()->whereKey($columnAdmin->id)->exists());
        $this->assertTrue(User::suspended()->whereKey($suspended->id)->exists());
        $this->assertTrue(User::active()->whereKey($columnAdmin->id)->exists());
        $this->assertTrue(User::byRole('admin')->whereKey($columnAdmin->id)->exists());
    }

    // ── Settings ───────────────────────────────────────────────────────

    public function test_settings_crud_with_value_type_validation_and_audit(): void
    {
        (new AdminSettingsSeeder)->run();
        (new AdminSettingsSeeder)->run(); // idempotent
        $this->assertSame(1, AdminSettings::byKey('platform.name')->count());
        $this->assertGreaterThan(0, AdminSettings::byCategory('platform')->count());

        $this->asAdmin()->getJson('/api/admin/settings?category=platform')
            ->assertOk()->assertJsonStructure(['data', 'currentPage', 'total']);

        $this->asAdmin()->putJson('/api/admin/settings/platform.name', ['settingValue' => 'Eventiq NG'])
            ->assertOk()
            ->assertJsonPath('data.settingValue', 'Eventiq NG')
            ->assertJsonPath('data.lastModifiedBy', $this->admin->id);
        $this->assertDatabaseHas('audit_logs', ['action' => 'admin_setting_changed']);

        // Wrong type / out-of-range for a number setting -> 422
        $this->asAdmin()->putJson('/api/admin/settings/payments.platform_commission_percentage', ['settingValue' => 'lots'])
            ->assertStatus(422);
        $this->asAdmin()->putJson('/api/admin/settings/payments.platform_commission_percentage', ['settingValue' => -1000])
            ->assertStatus(422);
        // Commission change is destructive: maker-checker (202),
        // applied only after a second admin approves.
        $pending = $this->asAdmin()->putJson('/api/admin/settings/payments.platform_commission_percentage', ['settingValue' => 12.5])
            ->assertStatus(202)
            ->assertJsonPath('requires_second_approval', true)
            ->assertJsonPath('data.settingValue', 10);
        $checker = User::factory()->create(['role' => 'admin', 'status' => 'active']);
        $this->actingAs($checker, 'sanctum')
            ->postJson('/api/admin/approvals/'.$pending->json('approval.id').'/approve')
            ->assertOk();
        $this->asAdmin()->getJson('/api/admin/settings/payments.platform_commission_percentage')
            ->assertOk()->assertJsonPath('data.settingValue', 12.5);

        // Non-editable setting -> 422
        $this->asAdmin()->putJson('/api/admin/settings/system.audit_retention_days', ['settingValue' => 30])
            ->assertStatus(422);
    }

    // ── Events ─────────────────────────────────────────────────────────

    public function test_events_list_has_aggregates_without_organizer_secrets(): void
    {
        $organizer = Organizer::factory()->create(['displayName' => 'Acme Events']);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'title' => 'Lagos Tech Fest',
            'status' => 'published',
            'start_datetime' => now()->addDays(5),
            'end_datetime' => now()->addDays(5)->addHours(4),
        ]);
        $order = Order::factory()->create(['event_id' => $event->id, 'status' => 'completed']);
        Payment::factory()->create([
            'order_id' => $order->id, 'status' => 'success', 'amount' => 20000,
            'payment_method' => 'card', 'customer_email' => 'buyer@example.com',
        ]);
        Ticket::factory()->count(3)->create(['event_id' => $event->id, 'status' => 'valid']);

        $response = $this->asAdmin()->getJson('/api/admin/events?search=Lagos');

        $response->assertOk()
            ->assertJsonPath('data.0.title', 'Lagos Tech Fest')
            ->assertJsonPath('data.0.organizerName', 'Acme Events')
            ->assertJsonPath('data.0.ticketsSold', 3)
            ->assertJsonPath('data.0.revenue', '20000.00');
        $this->assertIsInt($response->json('data.0.id'));
        $this->assertStringNotContainsString('subaccount', $response->content());
        $this->assertStringNotContainsString('commissionRate', $response->content());
    }

    public function test_flag_unflag_cancel_event_with_audit(): void
    {
        $event = Event::factory()->create(['status' => 'published']);

        $this->asAdmin()->postJson("/api/admin/events/{$event->id}/flag", ['reason' => 'Suspected fraud'])
            ->assertOk()
            ->assertJsonPath('data.status', 'flagged')
            ->assertJsonPath('data.flagReason', 'Suspected fraud')
            ->assertJsonPath('data.moderatedBy', $this->admin->id);
        $this->assertDatabaseHas('audit_logs', ['action' => 'event_flagged', 'target_id' => (string) $event->id]);
        $this->assertTrue(Event::flagged()->whereKey($event->id)->exists());

        $this->asAdmin()->postJson("/api/admin/events/{$event->id}/unflag", ['reason' => 'Cleared'])
            ->assertOk()->assertJsonPath('data.status', 'published');

        $this->asAdmin()->postJson("/api/admin/events/{$event->id}/cancel", ['reason' => 'Venue lost'])
            ->assertOk()
            ->assertJsonPath('data.status', 'cancelled')
            ->assertJsonPath('data.moderationReason', 'Venue lost');
        $this->assertTrue(Event::cancelled()->whereKey($event->id)->exists());

        $this->asAdmin()->postJson("/api/admin/events/{$event->id}/flag", ['reason' => 'again'])
            ->assertStatus(422);
    }

    // ── Payments ───────────────────────────────────────────────────────

    public function test_reconciliation_with_payments_does_not_500(): void
    {
        Payment::factory()->create(['status' => 'success', 'amount' => 1500.50, 'payment_method' => 'card']);
        Payment::factory()->create(['status' => 'failed', 'amount' => 500, 'payment_method' => 'ussd']);

        $response = $this->asAdmin()->getJson('/api/admin/payments/reconciliation');

        $response->assertOk()
            ->assertJsonStructure(['data', 'currentPage', 'total', 'report' => ['byStatus', 'byMethod'], 'chart'])
            ->assertJsonPath('total', 2)
            ->assertJsonPath('report.byStatus.success.count', 1)
            ->assertJsonPath('report.byStatus.success.gross', '1500.50');
        $this->assertSame('1500.50', collect($response->json('data'))->firstWhere('status', 'success')['amount']);

        $this->asAdmin()->getJson('/api/admin/payments?paymentMethod=ussd')
            ->assertOk()->assertJsonPath('total', 1);
        $this->assertSame(1, Payment::byPaymentMethod('card')->count());
        $this->assertNotNull(Payment::factory()->create());
    }

    // ── Dashboard + audit list ─────────────────────────────────────────

    public function test_dashboard_metrics_shape(): void
    {
        Event::factory()->create([
            'status' => 'published',
            'start_datetime' => now()->addDay(),
            'end_datetime' => now()->addDays(2),
        ]);
        Event::factory()->create(['status' => 'draft']);
        Event::factory()->create(['status' => 'pending_review']);
        $order = Order::factory()->create([
            'event_id' => Event::factory()->create(['status' => 'published'])->id,
            'status' => 'completed',
            'total_amount' => 9999,
            'currency' => 'NGN',
        ]);
        Payment::factory()->create(['status' => 'success', 'amount' => 9999, 'order_id' => $order->id]);

        $this->asAdmin()->getJson('/api/admin/dashboard/metrics?period=30d')
            ->assertOk()
            ->assertJsonStructure(['data' => [
                'period', 'totalRevenue', 'activeEvents', 'pendingApprovals',
                'flaggedTransactions', 'failedPayouts',
                'revenueTrend', 'eventsTrend', 'transactionsTrend',
            ]])
            ->assertJsonPath('data.totalRevenue', '9999.00')
            ->assertJsonPath('data.pendingApprovals', 1);
    }

    public function test_audit_list_shape_and_filters(): void
    {
        app(AuditLogService::class)->log('user_suspended', 'user', $this->admin->id, ['reason' => 'test'], $this->admin->id);

        // user_suspended is confidential: hidden from a plain admin,
        // visible to a superadmin (fail-closed classification).
        $this->asAdmin()->getJson('/api/admin/audit-logs?action=user_suspended')
            ->assertOk()->assertJsonPath('total', 0);

        $superAdmin = User::factory()->create(['role' => 'superadmin', 'status' => 'active']);
        $this->actingAs($superAdmin, 'sanctum')->getJson('/api/admin/audit-logs?action=user_suspended')
            ->assertOk()
            ->assertJsonStructure(['data', 'currentPage', 'total'])
            ->assertJsonPath('data.0.action', 'user_suspended')
            ->assertJsonPath('data.0.targetType', 'user')
            ->assertJsonPath('data.0.performedByName', $this->admin->name);
    }

    // ── Audit persistence regression ───────────────────────────────────

    public function test_every_literal_audit_action_in_app_persists(): void
    {
        $pairs = $this->collectAuditLiterals();
        $this->assertNotEmpty($pairs);

        $service = app(AuditLogService::class);
        foreach ($pairs as [$action, $targetType]) {
            $before = DB::table('audit_logs')->count();
            $log = $service->log($action, $targetType, null, ['regression' => true], $this->admin->id);
            $this->assertNotNull($log, "Audit action {$action} ({$targetType}) was dropped");
            $this->assertSame($before + 1, DB::table('audit_logs')->count(), "Audit action {$action} did not persist");
        }
    }

    public function test_audit_aliases_canonicalize_and_unknown_actions_persist(): void
    {
        $service = app(AuditLogService::class);

        $service->log('refund.approved', 'refund_request', null, [], $this->admin->id);
        $this->assertDatabaseHas('audit_logs', ['action' => 'refund_approved']);
        $this->assertSame(1, AuditLog::byAction('refund.approved')->count());

        // Unregistered action: persists verbatim instead of vanishing.
        $log = $service->log('some.future_action', 'organizer', null, [], $this->admin->id);
        $this->assertNotNull($log);
        $this->assertDatabaseHas('audit_logs', ['action' => 'some.future_action', 'target_type' => 'organizer']);

        // System action without a user (refund job path).
        $log = $service->log('refund.completed', 'refund_request', null, [], null);
        $this->assertNotNull($log);
    }

    public function test_factories_work(): void
    {
        $this->assertNotNull(AdminSettings::factory()->create());
        $this->assertNotNull(AuditLog::factory()->create());
        $this->assertNotNull(\App\Features\Compliance\Models\AuditLog::factory()->create());
        $this->assertNotNull(Payment::factory()->create());
    }

    /** @return array<int, array{0:string,1:string}> */
    private function collectAuditLiterals(): array
    {
        $pairs = [];
        $files = new \RecursiveIteratorIterator(
            new \RecursiveDirectoryIterator(app_path(), \FilesystemIterator::SKIP_DOTS)
        );
        foreach ($files as $file) {
            if ($file->getExtension() !== 'php') {
                continue;
            }
            $content = file_get_contents($file->getPathname());
            // ->log('action', 'target', ...) and AuditLogger::log/forEvent('action', $user, 'target', ...)
            if (preg_match_all("/->log\\(\\s*'([^']+)'\\s*,\\s*'([^']+)'/", $content, $m, PREG_SET_ORDER)) {
                foreach ($m as $match) {
                    $pairs[$match[1].'|'.$match[2]] = [$match[1], $match[2]];
                }
            }
            if (preg_match_all("/AuditLogger::(?:log|forEvent)\\(\\s*'([^']+)'/", $content, $m)) {
                foreach ($m[1] as $action) {
                    $pairs[$action.'|event'] = [$action, 'event'];
                }
            }
            if (preg_match_all("/logAudit\\('([^']+)'/", $content, $m)) {
                foreach ($m[1] as $action) {
                    $pairs[$action.'|refund_request'] = [$action, 'refund_request'];
                }
            }
            // Ternary permission actions in UserManagementController.
            if (str_contains($content, "'permission_granted'")) {
                $pairs['permission_granted|user'] = ['permission_granted', 'user'];
                $pairs['permission_revoked|user'] = ['permission_revoked', 'user'];
            }
        }

        return array_values($pairs);
    }
}

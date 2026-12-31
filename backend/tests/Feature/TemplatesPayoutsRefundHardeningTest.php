<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Features\EmailNotifications\Services\HtmlSanitizer;
use App\Features\Payment\Models\OrganizerPayout;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\OrganizerBalance;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Services\PayoutTransferService;
use App\Features\Payouts\Services\SettlementService;
use App\Features\PushNotifications\Models\PushNotificationTemplate;
use App\Features\Refunds\Models\RefundRequest;
use App\Mail\RefundRequested;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Carbon\Carbon;
use Database\Seeders\SettlementPolicySeeder;
use Database\Seeders\SystemTemplatesSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\RateLimiter;
use Mockery;
use Tests\TestCase;

/**
 * Regression tests: templates wiring/test-send/authz, payout baseline /
 * maker-checker / clawback / idempotent retry / fraud / conditional /
 * audit / cooling-off, refund latest-by-ticket / search / eligibility.
 */
class TemplatesPayoutsRefundHardeningTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['email-templates-list', 'email-templates-send-test', 'push-templates',
            'push-templates-send-test', 'refund-request', 'refund-status', 'payouts-list'] as $name) {
            RateLimiter::for($name, fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        }
    }

    private function makeAdmin(string $roleName = 'admin'): User
    {
        $role = Role::firstOrCreate(['name' => $roleName], ['description' => $roleName, 'isSystemRole' => true]);
        $admin = User::factory()->create(['role_id' => $role->id, 'role' => 'admin']);
        $admin->roles()->attach($role);

        return $admin;
    }

    private function bearer(User $user): array
    {
        $this->app['auth']->forgetGuards();

        return ['Authorization' => 'Bearer '.$user->createToken('t')->plainTextToken];
    }

    private function makeOrganizer(): Organizer
    {
        $user = User::factory()->create();
        $role = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer', 'isSystemRole' => true]);
        $user->roles()->attach($role);

        return Organizer::create([
            'user_id' => $user->id, 'displayName' => $user->name,
            'verificationStatus' => 'verified',
            'paystack_connect_status' => 'enabled',
            'paystack_subaccount_code' => 'SUB_test',
            'paystack_recipient_code' => 'RCP_test',
            'currency' => 'NGN',
        ]);
    }

    private function policy(Organizer $organizer, array $overrides = []): SettlementPolicy
    {
        return SettlementPolicy::factory()->create(array_merge([
            'organizer_id' => $organizer->id,
            'platform_commission_percentage' => '10.00',
            'processing_fee_percentage' => '0.00',
            'tax_withholding_percentage' => '0.00',
            'minimum_payout_threshold' => '100.00',
            'payout_hold_days' => 0,
            'requires_approval' => true,
            'auto_approve_threshold' => null,
        ], $overrides));
    }

    private function order(Event $event, string $amount, string $at, string $status = 'completed'): Order
    {
        $order = Order::factory()->create([
            'event_id' => $event->id, 'total_amount' => $amount,
            'currency' => 'NGN', 'status' => $status,
        ]);
        DB::table('orders')->where('id', $order->id)->update(['created_at' => $at, 'updated_at' => $at]);

        return $order->fresh();
    }

    // ---------- Templates ----------

    public function test_sanitizer_strips_xss_but_keeps_links_styles_images(): void
    {
        $html = HtmlSanitizer::clean(
            '<p onclick="alert(1)" style="color:red;behavior:url(x)">Hi '
            .'<a href="javascript:alert(1)">bad</a> '
            .'<a href="https://example.com/x">good</a> '
            .'<img src="https://example.com/i.png" onerror="alert(1)"></p>'
            .'<script>alert(1)</script><iframe src="https://evil.example"></iframe>'
        );
        $this->assertStringNotContainsString('onclick', $html);
        $this->assertStringNotContainsString('javascript:', $html);
        $this->assertStringNotContainsString('<script', $html);
        $this->assertStringNotContainsString('<iframe', $html);
        $this->assertStringNotContainsString('onerror', $html);
        $this->assertStringContainsString('href="https://example.com/x"', $html);
        $this->assertStringContainsString('src="https://example.com/i.png"', $html);
        $this->assertStringContainsString('color: red', $html);
    }

    public function test_email_template_aliases_null_422_crlf_and_unique_active(): void
    {
        $admin = $this->makeAdmin();
        // Frontend alias payload {key, content}
        $first = $this->postJson('/api/admin/email-templates', [
            'name' => 'Welcome', 'key' => 'welcome_email', 'subject' => 'Hi {{user.name}}',
            'content' => '<p>Hello {{user.name}}</p>', 'isActive' => true,
            'fromName' => 'Eventiq', 'fromEmail' => 'hello@example.com',
        ], $this->bearer($admin))->assertCreated();
        $first->assertJsonPath('data.type', 'welcome_email')
            ->assertJsonPath('data.content', '<p>Hello {{user.name}}</p>')
            ->assertJsonPath('data.fromEmail', 'hello@example.com');

        $second = $this->postJson('/api/admin/email-templates', [
            'name' => 'Welcome v2', 'type' => 'welcome_email', 'subject' => 'Hi again',
            'html_body' => '<p>v2</p>', 'is_active' => true,
        ], $this->bearer($admin))->assertCreated();

        // Exactly one active per type; first was deactivated.
        $this->assertSame(1, EmailTemplate::where('type', 'welcome_email')->where('is_active', true)->count());
        $this->assertFalse(EmailTemplate::find($first->json('data.id'))->is_active);

        // Explicit null on update is 422, not a silent no-op.
        $this->patchJson('/api/admin/email-templates/'.$second->json('data.id'),
            ['subject' => null], $this->bearer($admin))->assertStatus(422);
        // CRLF header injection rejected.
        $this->patchJson('/api/admin/email-templates/'.$second->json('data.id'),
            ['subject' => "Hi\r\nBcc: victim@example.com"], $this->bearer($admin))->assertStatus(422);
        $this->patchJson('/api/admin/email-templates/'.$second->json('data.id'),
            ['from_email' => "a@example.com\r\nBcc: victim@example.com"], $this->bearer($admin))->assertStatus(422);

        // Toggle endpoint flips is_active.
        $this->patchJson('/api/admin/email-templates/'.$second->json('data.id').'/toggle-active',
            ['isActive' => false], $this->bearer($admin))
            ->assertOk()->assertJsonPath('data.isActive', false);
    }

    public function test_mjml_preserved_and_html_edit_clears_it(): void
    {
        $admin = $this->makeAdmin();
        $mjml = '<mjml><mj-body><mj-section background-color="#f8fafc"><mj-column>'
            .'<mj-text font-size="20px" color="#111111">Hello {{user.name}}</mj-text>'
            .'</mj-column></mj-section></mj-body></mjml>';
        $created = $this->postJson('/api/admin/email-templates', [
            'name' => 'MJML', 'type' => 'order_confirmation', 'subject' => 'Order',
            'mjml_body' => $mjml,
        ], $this->bearer($admin))->assertCreated();
        $template = EmailTemplate::find($created->json('data.id'));
        $this->assertSame($mjml, $template->mjml_body);
        $this->assertStringContainsString('Hello {{user.name}}', $template->html_body);
        $this->assertSame($mjml, $created->json('data.content'));

        $this->patchJson('/api/admin/email-templates/'.$template->id,
            ['html_body' => '<p>Edited HTML</p>'], $this->bearer($admin))->assertOk();
        $template->refresh();
        $this->assertNull($template->mjml_body);
        $this->assertStringContainsString('Edited HTML', $template->html_body);
    }

    public function test_superadmin_spellings_pass_template_authz(): void
    {
        foreach (['superadmin', 'super_admin'] as $roleName) {
            $user = $this->makeAdmin($roleName);
            $this->getJson('/api/admin/email-templates', $this->bearer($user))->assertOk();
            $this->getJson('/api/admin/push-templates', $this->bearer($user))->assertOk();
            $this->getJson('/api/admin/settlements', $this->bearer($user))->assertOk();
        }
        $plain = User::factory()->create();
        $this->getJson('/api/admin/email-templates', $this->bearer($plain))->assertForbidden();
    }

    public function test_db_template_wires_into_mailer_and_fallback_when_inactive(): void
    {
        $refund = RefundRequest::factory()->create([
            'reference_number' => 'REF-WIRE1', 'refund_amount' => '5000.00',
            'approved_amount' => '5000.00', 'status' => 'pending',
        ]);
        // No DB template: hardcoded subject.
        $fallback = new RefundRequested($refund);
        $fallback->build();
        $this->assertSame('Refund Request Received - REF-WIRE1', $fallback->subject);

        EmailTemplate::create([
            'name' => 'Refund', 'type' => 'refund_requested',
            'subject' => 'We got it {{refund.reference}}',
            'html_body' => '<p>Amount {{refund.amount}}</p><script>alert(1)</script>',
            'from_name' => 'Eventiq Support', 'from_email' => 'support@example.com',
            'is_active' => true,
        ]);
        $wired = new RefundRequested($refund);
        $wired->build();
        $this->assertSame('We got it REF-WIRE1', $wired->subject);
        $this->assertStringNotContainsString('<script', $wired->render());
        $this->assertStringContainsString('5,000', $wired->render());
    }

    public function test_email_test_send_rendered_dedupe_and_audit(): void
    {
        Mail::fake();
        $admin = $this->makeAdmin();
        $template = EmailTemplate::create([
            'name' => 'Welcome', 'type' => 'welcome_email',
            'subject' => 'Welcome {{user.name}}',
            'html_body' => '<p>Hi {{user.name}}</p>', 'is_active' => true,
        ]);
        $payload = ['template_id' => $template->id, 'recipient_email' => 'ada@example.com',
            'idempotency_key' => 'test-key-1'];
        $this->postJson('/api/admin/email-templates/send-test', $payload, $this->bearer($admin))
            ->assertOk()->assertJsonPath('data.status', 'queued')
            ->assertJsonPath('data.subject', '[TEST] Welcome Ada Lovelace');
        $this->postJson('/api/admin/email-templates/send-test', $payload, $this->bearer($admin))
            ->assertOk()->assertJsonPath('data.status', 'duplicate');
        Mail::assertQueuedCount(1);
        $this->assertDatabaseHas('audit_logs', ['action' => 'email_template.test_sent']);
    }

    public function test_push_toggle_test_send_dedupe_prefs_and_template_wiring(): void
    {
        Queue::fake();
        $admin = $this->makeAdmin();
        $template = PushNotificationTemplate::create([
            'name' => 'Order', 'type' => 'order_confirmation',
            'title' => 'Confirmed {{event.title}}', 'body' => 'See you at {{event.title}}',
            'is_active' => true,
        ]);
        $this->patchJson('/api/admin/push-templates/'.$template->id.'/toggle-active',
            ['isActive' => false], $this->bearer($admin))
            ->assertOk()->assertJsonPath('data.is_active', false);
        $this->patchJson('/api/admin/push-templates/'.$template->id,
            ['is_active' => true], $this->bearer($admin))->assertOk();

        $user = User::factory()->create();
        \App\Features\PushNotifications\Models\PushNotificationDevice::factory()
            ->count(2)->create(['user_id' => $user->id]);
        $payload = ['user_id' => $user->id, 'template_id' => $template->id,
            'idempotency_key' => 'push-test-1'];
        $this->postJson('/api/admin/push-templates/send-test', $payload, $this->bearer($admin))
            ->assertStatus(202)->assertJsonPath('data.status', 'queued')
            ->assertJsonPath('data.title', 'Confirmed Lagos Tech Fest');
        $this->postJson('/api/admin/push-templates/send-test', $payload, $this->bearer($admin))
            ->assertStatus(202)->assertJsonPath('data.status', 'duplicate');
        // One job total (fans out to both devices), prefs respected by default.
        Queue::assertPushed(\App\Features\PushNotifications\Jobs\SendPushNotificationJob::class, 1);
        Queue::assertPushed(\App\Features\PushNotifications\Jobs\SendPushNotificationJob::class,
            fn ($job) => $job->bypassPreferences === false);
        $this->assertDatabaseHas('audit_logs', ['action' => 'push_template.test_sent']);
    }

    public function test_seeders_idempotent(): void
    {
        (new SystemTemplatesSeeder())->run();
        (new SystemTemplatesSeeder())->run();
        $this->assertSame(1, EmailTemplate::where('type', 'order_confirmation')->where('is_active', true)->count());
        $this->assertSame(1, PushNotificationTemplate::where('type', 'order_confirmation')->where('is_active', true)->count());
        $this->assertTrue(EmailTemplate::where('type', 'password_reset')->where('is_system_template', true)->exists());

        (new SettlementPolicySeeder())->run();
        (new SettlementPolicySeeder())->run();
        $this->assertSame(1, SettlementPolicy::whereNull('organizer_id')
            ->where('organizer_tier', 'standard')->where('is_active', true)->count());
    }

    // ---------- Payouts ----------

    public function test_baseline_guard_excludes_historical_orders(): void
    {
        $organizer = $this->makeOrganizer();
        $this->policy($organizer);
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $this->order($event, '50000.00', '2026-11-01 10:00:00'); // historical, maybe paid outside
        $this->order($event, '10000.00', '2026-12-03 10:00:00');

        $result = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-12-01')->startOfDay(), Carbon::parse('2026-12-07')->endOfDay());
        $this->assertTrue($result['created']);
        $this->assertSame(1, $result['historical_excluded']);
        $this->assertSame('10000.00', $result['payout']->gross_revenue);
    }

    public function test_refunded_order_not_double_counted_and_negative_carry(): void
    {
        $organizer = $this->makeOrganizer();
        $this->policy($organizer);
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);

        // Period 1: settle 10000 (payout 9000 after 10% commission).
        $order = $this->order($event, '10000.00', '2026-11-03 10:00:00');
        $r1 = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-11-01')->startOfDay(), Carbon::parse('2026-11-07')->endOfDay());
        $this->assertSame('9000.00', $r1['payout']->payout_amount);

        // Full refund after settlement: period 2 is pure clawback.
        $order->forceFill(['status' => 'refunded'])->save();
        $refund = RefundRequest::factory()->create([
            'event_id' => $event->id, 'order_id' => $order->id, 'status' => 'completed',
            'refund_amount' => '10000.00', 'approved_amount' => '10000.00', 'currency' => 'NGN',
        ]);
        DB::table('refund_requests')->where('id', $refund->id)
            ->update(['completed_at' => '2026-11-10 10:00:00']);
        $r2 = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-11-08')->startOfDay(), Carbon::parse('2026-11-14')->endOfDay());
        $this->assertTrue($r2['created']);
        // Gross 0 (order already consumed), deduction 10000, commission
        // reversal +1000 => debt 9000 carried, zero payout.
        $this->assertSame('0.00', $r2['payout']->payout_amount);
        $this->assertSame('9000.00', $r2['payout']->carry_forward_amount);
        $this->assertSame('-9000.00', OrganizerBalance::balanceFor($organizer->id, 'NGN'));

        // Period 3: new earnings absorb the debt first.
        $this->order($event, '20000.00', '2026-11-16 10:00:00');
        $r3 = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-11-15')->startOfDay(), Carbon::parse('2026-11-21')->endOfDay());
        // raw 18000 - 9000 debt = 9000
        $this->assertSame('9000.00', $r3['payout']->payout_amount);
        $this->assertSame('9000.00', $r3['payout']->balance_carry_applied);
        $this->assertSame('0.00', OrganizerBalance::balanceFor($organizer->id, 'NGN'));
    }

    public function test_chargeback_partial_remainder_clawback(): void
    {
        $organizer = $this->makeOrganizer();
        $this->policy($organizer);
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $order = $this->order($event, '10000.00', '2026-12-03 10:00:00', 'chargeback');
        Payment::factory()->create([
            'order_id' => $order->id, 'amount' => '10000.00', 'currency' => 'NGN',
            'status' => 'charged_back', 'refunded_amount' => '4000.00',
            'refunded_at' => '2026-12-05 10:00:00',
        ]);
        $refund = RefundRequest::factory()->create([
            'event_id' => $event->id, 'order_id' => $order->id, 'status' => 'completed',
            'refund_amount' => '4000.00', 'approved_amount' => '4000.00', 'currency' => 'NGN',
        ]);
        DB::table('refund_requests')->where('id', $refund->id)
            ->update(['completed_at' => '2026-12-04 10:00:00']);

        $result = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-12-01')->startOfDay(), Carbon::parse('2026-12-07')->endOfDay());
        // Gross 10000 (chargeback stays in gross), deductions 4000
        // refund + 6000 chargeback remainder = 10000, net 0.
        $this->assertSame('10000.00', $result['payout']->gross_revenue);
        $this->assertSame('10000.00', $result['payout']->refunds_deducted);
        $this->assertSame('0.00', $result['payout']->net_revenue);
    }

    public function test_manual_settlement_consumes_orders_and_maker_checker(): void
    {
        $admin = $this->makeAdmin();
        $otherAdmin = $this->makeAdmin();
        $organizer = $this->makeOrganizer();
        $this->policy($organizer);
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $this->order($event, '10000.00', '2026-12-03 10:00:00');

        $created = $this->postJson('/api/admin/settlements', [
            'organizer_id' => $organizer->id,
            'settlement_period_start_date' => '2026-12-01',
            'settlement_period_end_date' => '2026-12-07',
            'gross_revenue' => 10000,
        ], $this->bearer($admin))->assertCreated();
        $payoutId = $created->json('data.id');
        $this->assertDatabaseHas('settlement_consumptions', ['payout_id' => $payoutId, 'kind' => 'order']);

        // Creator cannot approve; another admin can.
        $this->postJson("/api/admin/settlements/{$payoutId}/approve", [], $this->bearer($admin))
            ->assertStatus(422);
        $this->postJson("/api/admin/settlements/{$payoutId}/approve", [], $this->bearer($otherAdmin))
            ->assertOk()->assertJsonPath('data.status', 'approved');

        // Engine next period does not re-pay the consumed order.
        $result = app(SettlementService::class)->generateForOrganizer(
            $organizer, Carbon::parse('2026-12-08')->startOfDay(), Carbon::parse('2026-12-14')->endOfDay());
        $this->assertFalse($result['created']);
        $this->assertSame('no_earnings', $result['skipped_reason']);
    }

    public function test_generate_for_all_attributes_maker_and_blocks_self_approval(): void
    {
        $admin = $this->makeAdmin();
        $otherAdmin = $this->makeAdmin();
        $organizer = $this->makeOrganizer();
        $this->policy($organizer);
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $this->order($event, '10000.00', '2026-12-03 10:00:00');

        // Generate-for-all (no organizer_id) queues one job per
        // organizer (audit #59; sync queue in tests runs it inline):
        // the running admin is still the maker, not null.
        $this->postJson('/api/admin/settlements/generate', [
            'period_start' => '2026-12-01',
            'period_end' => '2026-12-07',
        ], $this->bearer($admin))->assertStatus(202)->assertJsonPath('queued', true);
        $payout = Payout::where('organizer_id', $organizer->id)->firstOrFail();
        $this->assertSame((string) $admin->id, (string) $payout->initiated_by);
        $this->assertSame((string) $admin->id, (string) $payout->calculation->calculated_by_user_id);
        $this->assertSame((string) $admin->id, $payout->makerId());

        // Same admin cannot approve (and so cannot then process);
        // another admin can.
        $this->postJson("/api/admin/settlements/{$payout->id}/approve", [], $this->bearer($admin))
            ->assertStatus(422);
        $this->assertSame(PayoutStatus::Calculated, $payout->fresh()->status);
        $this->postJson("/api/admin/settlements/{$payout->id}/approve", [], $this->bearer($otherAdmin))
            ->assertOk()->assertJsonPath('data.status', 'approved');

        // Legacy label-only attribution (calculated_by = admin:<id>,
        // both user-id columns null) is still maker-checked.
        $legacy = Payout::factory()->calculated()->create(['organizer_id' => $organizer->id]);
        PayoutCalculation::factory()->create([
            'payout_id' => $legacy->id,
            'organizer_id' => $organizer->id,
            'calculated_by' => 'admin:' . $admin->id,
            'calculated_by_user_id' => null,
        ]);
        $this->assertNull($legacy->fresh()->initiated_by);
        $this->postJson("/api/admin/settlements/{$legacy->id}/approve", [], $this->bearer($admin))
            ->assertStatus(422);
        $this->postJson("/api/admin/settlements/{$legacy->id}/approve", [], $this->bearer($otherAdmin))
            ->assertOk()->assertJsonPath('data.status', 'approved');
    }

    public function test_fraud_block_pre_claim_no_retry_burn_and_override(): void
    {
        $organizer = $this->makeOrganizer();
        $organizer->forceFill(['fraud_hold' => true, 'fraud_hold_reason' => 'review'])->save();
        OrganizerPayoutMethod::create([
            'organizer_id' => $organizer->id, 'bank_code' => '058', 'bank_name' => 'GTBank',
            'account_number' => '0123456789', 'account_name' => 'Org', 'is_default' => true,
        ]);
        $payout = Payout::factory()->approved()->create(['organizer_id' => $organizer->id]);
        PayoutCalculation::factory()->create([
            'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
            'calculation_details' => ['payout_amount' => (string) $payout->payout_amount],
        ]);

        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('initiatePayout')->andReturn(['id' => 'trf_1', 'status' => 'success']);
        $mock->shouldReceive('checkTransferStatus')->andReturn(['status' => 'success']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        try {
            app(PayoutTransferService::class)->process($payout->fresh());
            $this->fail('Expected fraud block');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('fraud', $e->getMessage());
        }
        $payout->refresh();
        $this->assertSame(PayoutStatus::Approved, $payout->status);
        $this->assertSame(0, $payout->retry_count);

        $result = app(PayoutTransferService::class)->process(
            $payout->fresh(), actorId: (string) User::factory()->create()->id,
            fraudOverride: true, fraudOverrideReason: 'Verified with organizer by phone');
        $this->assertSame(PayoutStatus::Completed, $result->status);
        $this->assertNotNull($result->fraud_override_at);
        $this->assertDatabaseHas('audit_logs', ['action' => 'payout.completed']);
        $audit = DB::table('audit_logs')->where('action', 'payout.completed')->first();
        $this->assertStringContainsString('6789', (string) $audit->changed_fields);
        $this->assertStringNotContainsString('0123456789', (string) $audit->changed_fields);
    }

    public function test_idempotent_retry_reconciles_same_reference_no_double_transfer(): void
    {
        $organizer = $this->makeOrganizer();
        OrganizerPayoutMethod::create([
            'organizer_id' => $organizer->id, 'bank_code' => '058', 'bank_name' => 'GTBank',
            'account_number' => '0123456789', 'account_name' => 'Org', 'is_default' => true,
        ]);
        $payout = Payout::factory()->approved()->create(['organizer_id' => $organizer->id]);
        PayoutCalculation::factory()->create([
            'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
            'calculation_details' => ['payout_amount' => (string) $payout->payout_amount],
        ]);

        // First attempt: gateway actually paid but response was lost.
        $references = [];
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('initiatePayout')
            ->andReturnUsing(function ($gateway, $amount, $bank, $narration, $reference) use (&$references) {
                $references[] = $reference;
                throw new \RuntimeException('response lost');
            });
        $this->app->instance(PaymentGatewayService::class, $mock);
        try {
            app(PayoutTransferService::class)->process($payout->fresh());
        } catch (\RuntimeException) {
        }
        $payout->refresh();
        $this->assertSame(PayoutStatus::Failed, $payout->status);
        $this->assertNotNull($payout->gateway_reference);
        $this->assertSame($payout->gateway_reference, $references[0]);

        // Retry: reconcile finds the transfer by reference; NO new transfer.
        $payout->forceFill(['next_retry_at' => now()->subMinute()])->save();
        $mock2 = Mockery::mock(PaymentGatewayService::class);
        $mock2->shouldNotReceive('initiatePayout');
        $mock2->shouldReceive('checkTransferStatus')
            ->with('paystack', $payout->gateway_reference)
            ->andReturn(['id' => 'trf_9', 'status' => 'success']);
        $this->app->instance(PaymentGatewayService::class, $mock2);
        $result = app(PayoutTransferService::class)->process($payout->fresh());
        $this->assertSame(PayoutStatus::Completed, $result->status);
        $this->assertSame(1, OrganizerPayout::count());
        $this->assertSame($payout->gateway_reference, OrganizerPayout::first()->reference);
    }

    public function test_conditional_transition_and_unique_settled_item(): void
    {
        $organizer = $this->makeOrganizer();
        $payout = Payout::factory()->calculated()->create(['organizer_id' => $organizer->id]);
        $stale = Payout::find($payout->id);
        $payout->markAsApproved();
        // Stale copy still thinks calculated; conditional update must lose.
        try {
            $stale->markAsCancelled('stale');
            $this->fail('Expected concurrent transition rejection');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('cannot transition', $e->getMessage());
        }
        $this->assertSame(PayoutStatus::Approved, $payout->fresh()->status);

        // Unique settled order at DB level.
        $orderId = (string) \Illuminate\Support\Str::uuid();
        \App\Features\Payouts\Models\SettlementConsumption::create([
            'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
            'kind' => 'order', 'order_id' => $orderId, 'amount' => '100.00', 'currency' => 'NGN',
        ]);
        $this->expectException(\Illuminate\Database\QueryException::class);
        \App\Features\Payouts\Models\SettlementConsumption::create([
            'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
            'kind' => 'order', 'order_id' => $orderId, 'amount' => '100.00', 'currency' => 'NGN',
        ]);
    }

    public function test_bank_encryption_reauth_cooling_off_and_verification(): void
    {
        $organizer = $this->makeOrganizer();
        $user = $organizer->user;
        $user->forceFill(['passwordHash' => Hash::make('secret-password')])->save();

        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->andReturn(['account_name' => 'Ada Organizer']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        $first = $this->postJson('/api/organizer/payout-methods', [
            'bank_code' => '058', 'bank_name' => 'GTBank',
            'account_number' => '0123456789', 'is_default' => true,
        ], $this->bearer($user))->assertCreated();
        $first->assertJsonPath('account_number_last4', '6789')
            ->assertJsonPath('verification_status', 'verified')
            ->assertJsonMissingPath('account_number');
        $raw = DB::table('organizer_payout_methods')->where('id', $first->json('id'))->value('account_number');
        $this->assertStringNotContainsString('0123456789', (string) $raw);
        $this->assertSame('0123456789', OrganizerPayoutMethod::find($first->json('id'))->account_number);

        // Change without re-auth is rejected; with re-auth it cools off.
        $this->postJson('/api/organizer/payout-methods', [
            'bank_code' => '044', 'bank_name' => 'Access',
            'account_number' => '9876543210', 'is_default' => true,
        ], $this->bearer($user))->assertStatus(422);
        $changed = $this->postJson('/api/organizer/payout-methods', [
            'bank_code' => '044', 'bank_name' => 'Access',
            'account_number' => '9876543210', 'is_default' => true,
            'current_password' => 'secret-password',
        ], $this->bearer($user))->assertCreated();
        $this->assertNotNull($changed->json('cooling_off_until'));

        // Payout to cooling-off account is blocked pre-claim.
        $payout = Payout::factory()->approved()->create(['organizer_id' => $organizer->id]);
        PayoutCalculation::factory()->create([
            'payout_id' => $payout->id, 'organizer_id' => $organizer->id,
            'calculation_details' => ['payout_amount' => (string) $payout->payout_amount],
        ]);
        try {
            app(PayoutTransferService::class)->process($payout->fresh());
            $this->fail('Expected cooling-off block');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('cooling-off', $e->getMessage());
        }
        $this->assertSame(PayoutStatus::Approved, $payout->fresh()->status);
        $this->assertSame(0, $payout->fresh()->retry_count);
    }

    public function test_summary_owed_export_csv_and_filters(): void
    {
        $admin = $this->makeAdmin();
        $organizer = $this->makeOrganizer();
        Payout::factory()->calculated()->create([
            'organizer_id' => $organizer->id, 'payout_amount' => '5000.00', 'currency' => 'NGN']);
        Payout::factory()->approved()->create([
            'organizer_id' => $organizer->id, 'payout_amount' => '3000.00', 'currency' => 'NGN']);
        Payout::factory()->completed()->create([
            'organizer_id' => $organizer->id, 'payout_amount' => '2000.00', 'currency' => 'USD']);

        $summary = $this->getJson('/api/admin/settlements/summary?currency=NGN', $this->bearer($admin))
            ->assertOk();
        $summary->assertJsonPath('total_owed', 8000)
            ->assertJsonPath('total_pending', 5000)
            ->assertJsonPath('total_approved', 3000)
            ->assertJsonPath('total_earned', 8000);

        $export = $this->getJson('/api/admin/settlements/export?currency=NGN', $this->bearer($admin))
            ->assertOk();
        $this->assertStringContainsString('bank_account_last4', $export->json('csv'));
        $this->assertSame(2, $export->json('count'));

        $csv = $this->get('/api/admin/settlements/export?format=csv&currency=USD', $this->bearer($admin));
        $csv->assertOk();
        $this->assertStringContainsString('text/csv', $csv->headers->get('Content-Type'));

        $this->getJson('/api/admin/settlements?currency=NG', $this->bearer($admin))->assertStatus(422);
        $this->getJson('/api/admin/settlements?status=bogus', $this->bearer($admin))->assertStatus(422);
    }

    // ---------- Refunds ----------

    private function refundTicket(User $user): array
    {
        $organizer = $user->organizer()->firstOrCreate([], ['displayName' => $user->name]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addDays(7), 'end_datetime' => now()->addDays(8),
            'currency' => 'NGN',
        ]);
        $order = Order::factory()->create([
            'user_id' => $user->id, 'event_id' => $event->id,
            'status' => 'completed', 'total_amount' => '5000.00', 'currency' => 'NGN',
        ]);
        $ticket = Ticket::factory()->create([
            'order_id' => $order->id, 'event_id' => $event->id,
            'user_id' => $user->id, 'status' => 'valid',
            'attendee_email' => $user->email,
        ]);

        return [$event, $order, $ticket];
    }

    public function test_refund_status_latest_by_ticket_reference_and_non_owner_404(): void
    {
        $user = User::factory()->create();
        [$event, $order, $ticket] = $this->refundTicket($user);
        $old = RefundRequest::factory()->create([
            'ticket_id' => $ticket->id, 'order_id' => $order->id, 'event_id' => $event->id,
            'user_id' => $user->id, 'status' => 'rejected', 'reference_number' => 'REF-OLD1',
        ]);
        DB::table('refund_requests')->where('id', $old->id)
            ->update(['created_at' => now()->subDays(2)]);
        $latest = RefundRequest::factory()->create([
            'ticket_id' => $ticket->id, 'order_id' => $order->id, 'event_id' => $event->id,
            'user_id' => $user->id, 'status' => 'pending', 'reference_number' => 'REF-NEW1',
        ]);

        // Bare ticket deep link resolves latest.
        $this->getJson('/api/refunds/status/'.$ticket->id, $this->bearer($user))
            ->assertOk()->assertJsonPath('data.refundRequestId', $latest->id);
        $this->getJson('/api/refunds/by-ticket/'.$ticket->id, $this->bearer($user))
            ->assertOk()->assertJsonPath('data.referenceNumber', 'REF-NEW1');
        // Reference number lookup.
        $this->getJson('/api/refunds/status/REF-NEW1', $this->bearer($user))
            ->assertOk()->assertJsonPath('data.refundRequestId', $latest->id);
        // Non-owner: 404 for every identifier form.
        $other = User::factory()->create();
        $this->getJson('/api/refunds/status/'.$ticket->id, $this->bearer($other))->assertNotFound();
        $this->getJson('/api/refunds/status/REF-NEW1', $this->bearer($other))->assertNotFound();
        $this->getJson('/api/refunds/status/'.$latest->id, $this->bearer($other))->assertNotFound();
    }

    public function test_refund_eligibility_prefetch_and_admin_search_detail(): void
    {
        $user = User::factory()->create(['name' => 'Ada Buyer', 'email' => 'ada-buyer@example.com']);
        [$event, $order, $ticket] = $this->refundTicket($user);

        $this->getJson('/api/refunds/eligibility/'.$ticket->id, $this->bearer($user))
            ->assertOk()->assertJsonPath('data.eligible', true)
            ->assertJsonPath('data.ticket.id', (string) $ticket->id);
        $other = User::factory()->create();
        $this->getJson('/api/refunds/eligibility/'.$ticket->id, $this->bearer($other))
            ->assertNotFound();

        $refund = RefundRequest::factory()->create([
            'ticket_id' => $ticket->id, 'order_id' => $order->id, 'event_id' => $event->id,
            'user_id' => $user->id, 'status' => 'pending', 'reference_number' => 'REF-SEARCH1',
        ]);
        // Now ineligible: active refund exists, still 200 payload.
        $this->getJson('/api/refunds/eligibility/'.$ticket->id, $this->bearer($user))
            ->assertOk()->assertJsonPath('data.eligible', false)
            ->assertJsonPath('data.existingRefund.referenceNumber', 'REF-SEARCH1');

        $admin = $this->makeAdmin();
        $this->getJson('/api/admin/refunds?search=REF-SEARCH', $this->bearer($admin))
            ->assertOk()->assertJsonPath('meta.total', 1)
            // PRD 209 filtered-set aggregates + CSV export.
            ->assertJsonPath('summary.pending_count', 1)
            ->assertJsonPath('summary.by_status.pending', 1);
        $export = $this->get('/api/admin/refunds/export?search=REF-SEARCH', $this->bearer($admin));
        $export->assertOk();
        // Audit #63: export streams; read the streamed body.
        $this->assertStringContainsString('REF-SEARCH1', $export->streamedContent());
        $this->assertStringContainsString('ada-buyer@example.com', $export->streamedContent());
        $this->getJson('/api/admin/refunds?search=ada-buyer@example.com', $this->bearer($admin))
            ->assertOk()->assertJsonPath('meta.total', 1);
        $this->getJson('/api/admin/refunds?status=bogus', $this->bearer($admin))->assertStatus(422);
        $this->getJson('/api/admin/refunds?event_id=abc', $this->bearer($admin))->assertStatus(422);
        $this->getJson('/api/admin/refunds/'.$refund->id, $this->bearer($admin))
            ->assertOk()
            ->assertJsonPath('data.user.email', 'ada-buyer@example.com')
            ->assertJsonPath('data.event.id', (int) $event->id)
            ->assertJsonPath('data.ticket.status', 'valid');
    }
}

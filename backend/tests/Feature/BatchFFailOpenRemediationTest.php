<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Payment\Services\PaymentMethodCaptureService;
use App\Features\Payouts\Models\Payout;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Notifications\DeliveryContactVerificationCode;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Notification;
use Tests\TestCase;

/**
 * Batch F (steps 259,265,267,269,270,274,293) backend:
 * delivery contact verification codes (259), payout/settlement
 * deep-link fetch + anti-enumeration (265), compliance schedule
 * auth (267), capture signal on order (270), free-form category +
 * CORS config (274), admin read/write rate limits (293).
 */
class BatchFFailOpenRemediationTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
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

    // ---- 259 ----------------------------------------------------

    public function test_delivery_email_code_flow_verifies_only_with_code(): void
    {
        Notification::fake();
        $user = $this->makeUser('attendee', ['email' => 'account@example.com']);
        $a = $this->actingAs($user, 'sanctum');

        $a->postJson('/api/users/me/delivery-settings/email-verification', [
            'email_address' => 'delivery@example.com',
        ])->assertOk();

        // Code went to the delivery address, not the account address.
        $code = null;
        Notification::assertSentOnDemand(DeliveryContactVerificationCode::class,
            function ($notification, $channels, $notifiable) use (&$code) {
                $code = $notification->code;

                return ($notifiable->routes['mail'] ?? null) === 'delivery@example.com';
            });
        $this->assertMatchesRegularExpression('/^\d{6}$/', $code);

        // Stored hashed only; not verified before confirm.
        $row = DB::table('delivery_contact_verifications')->first();
        $this->assertNotSame($code, $row->code_hash);
        $a->getJson('/api/users/me/delivery-settings')
            ->assertJsonPath('data.email_verified', false);

        // Wrong code: 422, attempt counted, still unverified.
        $wrong = $code === '000000' ? '000001' : '000000';
        $a->postJson('/api/users/me/delivery-settings/email-verification/confirm', ['code' => $wrong])
            ->assertStatus(422);
        $this->assertSame(1, (int) DB::table('delivery_contact_verifications')->value('attempts'));

        // Right code verifies; badge state flips server-side.
        $a->postJson('/api/users/me/delivery-settings/email-verification/confirm', ['code' => $code])
            ->assertOk()->assertJsonPath('data.email_verified', true);

        // Code is single-use.
        $a->postJson('/api/users/me/delivery-settings/email-verification/confirm', ['code' => $code])
            ->assertStatus(422);

        // Re-saving the same address keeps verification; changing it
        // resets and invalidates outstanding codes.
        $a->patchJson('/api/users/me/delivery-settings', ['email_address' => 'delivery@example.com'])
            ->assertJsonPath('data.email_verified', true);
        $a->patchJson('/api/users/me/delivery-settings', ['email_address' => 'other@example.com'])
            ->assertJsonPath('data.email_verified', false);
    }

    public function test_delivery_email_code_expiry_attempt_cap_and_cooldown(): void
    {
        Notification::fake();
        $user = $this->makeUser();
        $a = $this->actingAs($user, 'sanctum');

        $a->postJson('/api/users/me/delivery-settings/email-verification', [
            'email_address' => 'd@example.com',
        ])->assertOk();
        // Resend inside 60s cooldown is refused.
        $a->postJson('/api/users/me/delivery-settings/email-verification', [
            'email_address' => 'd@example.com',
        ])->assertStatus(422);

        // Expired code cannot verify even if correct.
        $code = null;
        Notification::assertSentOnDemand(DeliveryContactVerificationCode::class,
            function ($n) use (&$code) {
                $code = $n->code;

                return true;
            });
        DB::table('delivery_contact_verifications')
            ->update(['expires_at' => now()->subMinute()]);
        $a->postJson('/api/users/me/delivery-settings/email-verification/confirm', ['code' => $code])
            ->assertStatus(422);
        $a->getJson('/api/users/me/delivery-settings')
            ->assertJsonPath('data.email_verified', false);
    }

    public function test_delivery_phone_verification_501_without_provider_and_works_with(): void
    {
        $user = $this->makeUser();
        $a = $this->actingAs($user, 'sanctum');

        // Unconfigured: honest 501, never verified.
        Config::set('ticket-delivery.sms.api_key', null);
        Config::set('ticket-delivery.sms.sender_id', null);
        $a->postJson('/api/users/me/delivery-settings/phone-verification', [
            'phone_number' => '+2348012345678',
        ])->assertStatus(501)->assertJsonPath('error', 'sms_not_configured');
        $a->getJson('/api/users/me/delivery-settings')
            ->assertJsonPath('data.phone_verified', false)
            ->assertJsonPath('data.sms_verification_available', false);

        // Configured provider (HTTP faked): code sent via Termii shape.
        Config::set('ticket-delivery.sms.api_key', 'test-key');
        Config::set('ticket-delivery.sms.sender_id', 'Eventiq');
        Http::fake(['*' => Http::response(['message_id' => 'm1'], 200)]);
        $a->postJson('/api/users/me/delivery-settings/phone-verification', [
            'phone_number' => '+2348012345678',
        ])->assertOk();
        $sentCode = null;
        Http::assertSent(function ($request) use (&$sentCode) {
            if (preg_match('/code is (\d{6})/', (string) $request['sms'], $m)) {
                $sentCode = $m[1];
            }

            return $request['to'] === '+2348012345678';
        });
        $this->assertNotNull($sentCode);
        $a->postJson('/api/users/me/delivery-settings/phone-verification/confirm', ['code' => $sentCode])
            ->assertOk()->assertJsonPath('data.phone_verified', true);
    }

    // ---- 265 ----------------------------------------------------

    public function test_payout_deep_link_fetch_authz_and_anti_enumeration(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);
        $other = $this->makeUser('organizer');
        Organizer::factory()->create(['user_id' => $other->id, 'userId' => $other->id]);
        $admin = $this->makeUser('admin');
        $payout = Payout::factory()->create(['organizer_id' => $organizer->id]);

        // Owner + admin fetch by id.
        $this->actingAs($owner, 'sanctum')
            ->getJson("/api/organizer/payouts/{$payout->id}")->assertOk()
            ->assertJsonPath('data.id', $payout->id);
        $this->actingAs($admin, 'sanctum')
            ->getJson("/api/admin/settlements/{$payout->id}")->assertOk()
            ->assertJsonPath('data.id', $payout->id);

        // Foreign organizer: 404 (not 403, no existence leak).
        $this->actingAs($other, 'sanctum')
            ->getJson("/api/organizer/payouts/{$payout->id}")->assertNotFound();
        // Non-admin on admin settlement: forbidden by role middleware.
        $this->actingAs($owner, 'sanctum')
            ->getJson("/api/admin/settlements/{$payout->id}")->assertForbidden();
        // Malformed ids are routing 404s (whereUuid), never 500.
        $this->actingAs($owner, 'sanctum')
            ->getJson('/api/organizer/payouts/not-a-uuid')->assertNotFound();
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/settlements/12345')->assertNotFound();
        // Unknown uuid 404s the same way.
        $this->actingAs($owner, 'sanctum')
            ->getJson('/api/organizer/payouts/'.fake()->uuid())->assertNotFound();
    }

    // ---- 267 ----------------------------------------------------

    public function test_compliance_schedule_auth_wiring(): void
    {
        $admin = $this->makeUser('admin');
        $attendee = $this->makeUser();

        $this->postJson('/api/admin/compliance/reports/schedules', [
            'report_code' => 'access_audit', 'frequency' => 'weekly',
        ])->assertUnauthorized();
        $this->actingAs($attendee, 'sanctum')
            ->postJson('/api/admin/compliance/reports/schedules', [
                'report_code' => 'access_audit', 'frequency' => 'weekly',
            ])->assertForbidden();
        $this->actingAs($attendee, 'sanctum')
            ->getJson('/api/admin/compliance/reports')->assertForbidden();
        $this->actingAs($attendee, 'sanctum')
            ->getJson('/api/admin/compliance/audit-logs')->assertForbidden();

        $created = $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/compliance/reports/schedules', [
                'report_code' => 'access_audit', 'frequency' => 'weekly',
            ])->assertCreated();
        $this->assertNotNull($created->json('data.next_run_at'));
        // Schedule is listed back on the reports index for the UI.
        $list = $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/compliance/reports')->assertOk();
        $schedules = $list->json('data.schedules') ?? $list->json('schedules') ?? [];
        $this->assertContains($created->json('data.id'), array_column($schedules, 'id'));
    }

    // ---- 270 ----------------------------------------------------

    public function test_capture_stamps_order_and_resource_reports_saved(): void
    {
        $user = $this->makeUser();
        $order = Order::factory()->create([
            'user_id' => $user->id, 'status' => 'completed', 'save_payment_method' => true,
        ]);
        $verification = ['data' => [
            'currency' => 'NGN',
            'customer' => ['customer_code' => 'CUS_F'],
            'authorization' => [
                'authorization_code' => 'AUTH_batchf', 'reusable' => true,
                'signature' => 'SIG_F', 'last4' => '4242', 'exp_month' => '12',
                'exp_year' => '2030', 'card_type' => 'visa debit', 'bank' => 'Test Bank',
                'country_code' => 'NG', 'account_name' => 'Ada',
            ],
        ]];

        // Before capture: consent alone does not claim saved.
        $this->actingAs($user, 'sanctum')->getJson("/api/orders/{$order->id}")
            ->assertOk()->assertJsonPath('data.payment_method_saved', false);

        $method = app(PaymentMethodCaptureService::class)
            ->capture($user, 'paystack', $verification, $order->id);
        $this->assertNotNull($method);
        $this->assertSame($method->id, $order->fresh()->captured_payment_method_id);

        $this->actingAs($user, 'sanctum')->getJson("/api/orders/{$order->id}")
            ->assertOk()
            ->assertJsonPath('data.payment_method_saved', true)
            ->assertJsonPath('data.saved_payment_method_id', $method->id);
    }

    // ---- 274 ----------------------------------------------------

    public function test_free_form_category_and_cors_config(): void
    {
        // Unknown free-form category: 404 collection / empty list,
        // never 400 (ACCEPTED-DEVIATION, no closed category set).
        $this->getJson('/api/public/events/category/no-such-category-xyz')
            ->assertNotFound();
        $this->getJson('/api/events?category=no-such-category-xyz')->assertOk();

        // CORS: explicit env origins, wildcard stripped, credentials on.
        $cors = require config_path('cors.php');
        $this->assertNotContains('*', $cors['allowed_origins']);
        $this->assertTrue($cors['supports_credentials']);
        $this->assertNotEmpty($cors['allowed_origins']);
    }

    // ---- 293 ----------------------------------------------------

    public function test_admin_write_limit_five_and_reads_not_consuming_write_budget(): void
    {
        $admin = $this->makeUser('admin');
        $a = $this->actingAs($admin, 'sanctum');

        // Reads (dashboard fan-out shape) do not eat the write budget.
        for ($i = 0; $i < 10; $i++) {
            $a->getJson('/api/admin/dashboard')->assertOk();
        }
        for ($i = 0; $i < 5; $i++) {
            $a->postJson('/api/admin/events/999999/flag', ['reason' => 'x'])->assertNotFound();
        }
        $a->postJson('/api/admin/events/999999/flag', ['reason' => 'x'])->assertStatus(429);
    }
}

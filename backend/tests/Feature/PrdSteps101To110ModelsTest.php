<?php

namespace Tests\Feature;

use App\Features\Refunds\Models\RefundAppeal;
use App\Features\Refunds\Models\RefundPolicy;
use App\Features\Refunds\Models\RefundRequest;
use App\Features\Payouts\Enums\PayoutStatus;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\PayoutCalculation;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Checkout\Models\Payment;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\admin\Models\AdminSettings;
use App\Features\admin\Models\AuditLog as AdminAuditLog;
use App\Features\Compliance\Models\AuditLog as ComplianceAuditLog;
use App\Features\OfflineSync\Resources\OfflineTicketResource;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Models\AccessibilityPreference;
use App\Models\Event;
use App\Models\ApiKey;
use App\Models\AuditLog;
use App\Models\LanguagePreference;
use App\Models\Organizer;
use App\Models\Webhook;
use App\Features\Payment\Models\PaymentMethod;
use App\Models\WebhookDeliveryLog;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/** PRD steps 101-110: model/type/routing contract gaps and regressions. */
class PrdSteps101To110ModelsTest extends TestCase
{
    use RefreshDatabase;

    // Step 101: refund models — relations, accessors, scopes, casts.
    public function test_step101_refund_models(): void
    {
        $policy = RefundPolicy::factory()->create(['refund_window_days' => 14, 'is_active' => true]);
        RefundPolicy::factory()->create(['is_active' => false]);
        $this->assertSame(1, RefundPolicy::active()->count());
        $this->assertSame('Refunds allowed within 14 days of purchase', $policy->formatted_window);
        $this->assertNotNull($policy->event);
        $this->assertNotNull($policy->organizer);
        $this->assertIsArray($policy->allowed_refund_methods);

        $rejected = RefundRequest::factory()->create([
            'refund_policy_id' => $policy->id,
            'event_id' => $policy->event_id,
            'status' => 'rejected',
            'appeal_count' => 2,
            'original_amount' => '1234.5',
            'currency' => 'USD',
            'reviewed_at' => now(),
            'payment_gateway_response' => ['code' => 'x'],
        ]);
        $this->assertSame('$1,234.50', $rejected->formatted_amount);
        $this->assertSame('red', $rejected->status_badge_color);
        $this->assertTrue($rejected->is_eligible_for_appeal);
        $this->assertSame('1234.50', $rejected->original_amount);
        $this->assertSame(['code' => 'x'], $rejected->payment_gateway_response);
        $this->assertSame($policy->id, $rejected->refundPolicy->id);
        $this->assertTrue($policy->refundRequests->contains($rejected));
        $this->assertNotNull($rejected->user);
        $this->assertNotNull($rejected->event);
        $this->assertSame(1, RefundRequest::forUser($rejected->user_id)->count());
        $this->assertSame(1, RefundRequest::byStatus('rejected')->count());
        $this->assertSame(1, RefundRequest::byEvent($policy->event_id)->count());

        $exhausted = RefundRequest::factory()->make(['status' => 'rejected', 'appeal_count' => 3, 'reviewed_at' => now()]);
        $this->assertFalse($exhausted->is_eligible_for_appeal);
        $pending = RefundRequest::factory()->make(['status' => 'pending']);
        $this->assertSame('amber', $pending->status_badge_color);
        $this->assertFalse($pending->is_eligible_for_appeal);

        $appeal = RefundAppeal::factory()->create([
            'refund_request_id' => $rejected->id,
            'user_id' => $rejected->user_id,
            'status' => 'pending',
        ]);
        $reviewer = User::factory()->create();
        $appeal->forceFill(['reviewed_by' => $reviewer->id, 'reviewed_at' => now()])->save();
        $this->assertSame($rejected->id, $appeal->refundRequest->id);
        $this->assertSame($reviewer->id, $appeal->reviewer->id);
        $this->assertSame(1, RefundAppeal::forUser($rejected->user_id)->count());
        $this->assertSame(1, RefundAppeal::pending()->count());
        $this->assertNotNull($appeal->fresh()->reviewed_at);
    }

    // Step 102: payout models — scopes, immutability, transition guard.
    public function test_step102_payout_models(): void
    {
        $policy = SettlementPolicy::factory()->create([
            'organizer_tier' => 'gold', 'is_active' => true,
            'requires_approval' => true, 'auto_approve_threshold' => '1000.00',
            'allowed_payout_methods' => ['bank_transfer'],
        ]);
        SettlementPolicy::factory()->create(['organizer_tier' => 'gold', 'is_active' => false]);
        $this->assertSame(1, SettlementPolicy::active()->byTier('gold')->count());
        $this->assertTrue($policy->canAutoApprove('1000.00'));
        $this->assertFalse($policy->canAutoApprove('1000.01'));
        $this->assertSame(['bank_transfer'], $policy->allowed_payout_methods);

        // Pin the settlement period: the factory offsets periods per instance
        // (unique organizer+period), so after many factory payouts in one
        // process the default period can fall outside the range below
        // (observed on PG CI: byDateRange count 0).
        $payout = Payout::factory()->create([
            'status' => PayoutStatus::Pending,
            'settlement_period_start_date' => now()->subDays(14)->startOfDay(),
            'settlement_period_end_date' => now()->subDays(8)->endOfDay(),
        ]);
        $this->assertTrue($payout->isPending());
        $this->assertFalse($payout->isCompleted());
        $this->assertSame(1, Payout::byOrganizer($payout->organizer_id)->pending()->count());
        $this->assertSame(1, Payout::byStatus('pending')->count());
        $this->assertSame(1, Payout::byDateRange(now()->subYear(), now()->addYear())->count());
        $this->assertNotNull($payout->organizer);

        // Direct save cannot skip approval/processing.
        try {
            $payout->forceFill(['status' => PayoutStatus::Completed])->save();
            $this->fail('pending -> completed direct save must be rejected');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('cannot transition', $e->getMessage());
        }
        $this->assertSame(PayoutStatus::Pending, $payout->fresh()->status);

        // Legal direct transition (settlement generation path) still works.
        $payout->refresh()->forceFill(['status' => PayoutStatus::Calculated])->save();
        $this->assertSame(PayoutStatus::Calculated, $payout->fresh()->status);

        // Negative fee/tax amounts rejected like negative payout_amount.
        foreach (['platform_commission_amount', 'processing_fee_amount', 'tax_withholding_amount'] as $field) {
            try {
                Payout::factory()->make()->forceFill([$field => '-1.00'])->save();
                $this->fail("{$field} negative must be rejected");
            } catch (\InvalidArgumentException $e) {
                $this->assertStringContainsString($field, $e->getMessage());
            }
        }

        $calc = PayoutCalculation::factory()->create(['payout_id' => $payout->id]);
        $this->assertSame($payout->id, $calc->payout->id);
        $this->assertIsArray($calc->getCalculationSummary());
        $this->assertIsArray($calc->event_ids);
        try {
            $calc->forceFill(['total_order_count' => 99])->save();
            $this->fail('PayoutCalculation update must be rejected (append-only)');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('append-only', $e->getMessage());
        }
        try {
            $calc->delete();
            $this->fail('PayoutCalculation delete must be rejected (append-only)');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('append-only', $e->getMessage());
        }
    }

    // Step 103: admin models/TS contract — settings, audit, model scopes.
    public function test_step103_admin_models(): void
    {
        $admin = User::factory()->create(['role' => 'admin', 'status' => 'active']);
        $setting = AdminSettings::factory()->create([
            'setting_key' => 'platform.test_key', 'category' => 'platform',
            'is_editable' => true, 'last_modified_by' => $admin->id,
        ]);
        AdminSettings::factory()->create(['category' => 'fraud', 'is_editable' => false]);
        $this->assertTrue(AdminSettings::byCategory('platform')->editable()->whereKey($setting->id)->exists()); // seeded settings also exist
        $this->assertSame($setting->id, AdminSettings::byKey('platform.test_key')->first()->id);
        $this->assertSame($admin->id, $setting->lastModifiedBy->id);

        $log = AdminAuditLog::create([
            'user_id' => $admin->id, 'action' => 'user_suspended',
            'target_type' => 'user', 'target_id' => $admin->id,
            'description' => 'test', 'metadata' => ['k' => 'v'],
        ]);
        $this->assertSame($admin->id, $log->user->id);
        $this->assertSame(['k' => 'v'], $log->metadata);
        $this->assertTrue(AdminAuditLog::byAction('user_suspended')->byAdmin($admin->id)->whereKey($log->id)->exists());
        $this->assertTrue(AdminAuditLog::recent(7)->whereKey($log->id)->exists());
        $this->assertTrue($admin->auditLogs->contains($log));
        $this->assertSame(1, User::byRole('admin')->byStatus('active')->whereKey($admin->id)->count());
        $this->assertIsString($admin->getStatusBadgeColor());

        $event = Event::factory()->create(['status' => 'published']);
        $this->assertTrue(Event::byStatus('published')->whereKey($event->id)->exists());
        $this->assertIsString($event->getStatusLabel());

        $payment = Payment::factory()->create(['status' => 'success', 'payment_method' => 'card']);
        $this->assertTrue(Payment::byStatus('success')->byPaymentMethod('card')->whereKey($payment->id)->exists());
        $this->assertIsString($payment->getStatusLabel());

        // Canonical fraud status scopes include legacy stored values.
        FraudEvent::factory()->create(['status' => 'flagged', 'risk_score' => 80]);
        FraudEvent::factory()->create(['status' => 'pending', 'risk_score' => 10]);
        FraudEvent::factory()->create(['status' => 'confirmed_fraud', 'risk_score' => 95]);
        $this->assertSame(2, FraudEvent::byStatus('pending')->count());
        $this->assertSame(2, FraudEvent::whereStatus('pending')->count());
        $this->assertSame(1, FraudEvent::byStatus('rejected')->count());
        $this->assertSame(2, FraudEvent::byRiskScore(70)->count());
    }

    // Step 104: compliance AuditLog — scopes, enum casts, masking, immutability.
    public function test_step104_compliance_audit_log(): void
    {
        $user = User::factory()->create();
        $log = ComplianceAuditLog::create([
            'user_id' => $user->id, 'action' => 'user_login', 'target_type' => 'user',
            'target_id' => $user->id, 'status' => 'success',
            'compliance_classification' => 'internal',
            'ip_address' => '203.0.113.9',
            'request_data' => ['password' => 'hunter2', 'note' => 'raw-body'],
            'response_data' => ['token' => 'tok123'],
            'changed_fields' => ['api_token' => 'tok123'],
            'metadata' => ['k' => 'v'],
            'geolocation' => ['ip_address' => '203.0.113.9'],
        ]);
        $this->assertSame($user->id, $log->user->id);
        $this->assertIsArray($log->metadata);
        $this->assertTrue(ComplianceAuditLog::byAction('user_login')->whereKey($log->id)->exists());
        $this->assertTrue(ComplianceAuditLog::byTargetType('user')->whereKey($log->id)->exists());
        $this->assertTrue(ComplianceAuditLog::byStatus('success')->whereKey($log->id)->exists());
        $this->assertTrue(ComplianceAuditLog::byClassification('internal')->whereKey($log->id)->exists());
        $this->assertTrue(ComplianceAuditLog::forDateRange(now()->subDay(), now()->addDay())->whereKey($log->id)->exists());
        $this->assertFalse(ComplianceAuditLog::forDateRange(now()->addDay(), now()->addDays(2))->whereKey($log->id)->exists());

        $masked = $log->maskSensitiveData();
        $this->assertNull($masked['request_data']);
        $this->assertNull($masked['response_data']);
        $this->assertSame('203.xxx.xxx.xxx', $masked['ip_address']);
        $json = json_encode($masked);
        $this->assertStringNotContainsString('hunter2', $json);
        $this->assertStringNotContainsString('tok123', $json);
        $this->assertStringNotContainsString('raw-body', $json);
        // Masking never mutates the model.
        $this->assertNotNull($log->request_data);

        // Immutable after creation (user_id/created_at included).
        try {
            $log->forceFill(['user_id' => User::factory()->create()->id])->save();
            $this->fail('audit log update must be rejected');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('immutable', $e->getMessage());
        }
    }

    // Step 105: offline sync models/resources.
    public function test_step105_offline_sync_models(): void
    {
        $user = User::factory()->create();
        $device = PushNotificationDevice::factory()->create([
            'user_id' => $user->id, 'offline_enabled' => true,
            'last_sync_at' => now()->subMinutes(90),
        ]);
        $this->assertSame($user->id, $device->user->id);
        $this->assertGreaterThanOrEqual(89, $device->lastSyncedMinutesAgo());
        $this->assertTrue($device->isStale(60));
        $this->assertSame(1, PushNotificationDevice::forUser($user->id)->count());
        $this->assertArrayHasKey('offline_enabled', PushNotificationDevice::validationRules());
        $this->assertArrayNotHasKey('token', $device->toArray());
        $this->assertArrayNotHasKey('device_secret', $device->toArray());

        $never = PushNotificationDevice::factory()->make(['last_sync_at' => null]);
        $this->assertNull($never->lastSyncedMinutesAgo());

        // Non-boolean offline_enabled must not be cast-laundered to true.
        try {
            PushNotificationDevice::factory()->create([
                'user_id' => $user->id, 'offline_enabled' => 'false',
            ]);
            $this->fail("offline_enabled='false' string must be rejected");
        } catch (\Illuminate\Validation\ValidationException $e) {
            $this->assertArrayHasKey('offline_enabled', $e->errors());
        }

        // Duplicate live token rejected (unique per device, stronger than per-user).
        $token = 'device-token-'.str_repeat('a', 32);
        PushNotificationDevice::factory()->create(['user_id' => $user->id, 'token' => $token]);
        try {
            PushNotificationDevice::factory()->create(['user_id' => $user->id, 'token' => $token]);
            $this->fail('duplicate device token must be rejected');
        } catch (\Illuminate\Validation\ValidationException|\Illuminate\Database\QueryException $e) {
            $this->addToAssertionCount(1);
        }

        // OfflineTicketResource: flat shape, no email/gateway leakage.
        $ticket = \App\Features\Checkout\Models\Ticket::factory()->create();
        $ticket->load(['event', 'ticketTier', 'order']);
        $data = (new OfflineTicketResource($ticket))->toArray(request());
        foreach (['id', 'eventId', 'ticketTierId', 'qrCodeData', 'orderId', 'orderNumber', 'status', 'barcodeType', 'validUntil'] as $key) {
            $this->assertArrayHasKey($key, $data, $key);
        }
        $this->assertSame('qr', $data['barcodeType']);
        $this->assertArrayNotHasKey('attendeeEmail', $data);
        $this->assertArrayNotHasKey('paymentIntentId', $data);
    }

    // Step 106: accessibility/language preference models.
    public function test_step106_preference_models(): void
    {
        $user = User::factory()->create();
        $a11y = AccessibilityPreference::getOrCreateForUser($user->id);
        $this->assertSame(16, $a11y->font_size);
        $this->assertSame($a11y->id, AccessibilityPreference::getOrCreateForUser($user->id)->id);
        $this->assertSame($user->id, $a11y->user->id);
        $arr = $a11y->toArray();
        $this->assertSame(16, $arr['fontSize']);
        $this->assertSame('none', $arr['colorBlindnessMode']);
        $this->assertArrayHasKey('font_size', AccessibilityPreference::validationRules());

        foreach ([['font_size' => 11], ['font_size' => 25], ['line_height' => 2.5],
                  ['letter_spacing' => 0.5], ['color_blindness_mode' => 'bogus']] as $bad) {
            try {
                $a11y->refresh()->fill($bad)->save();
                $this->fail('invalid a11y preference must be rejected: '.json_encode($bad));
            } catch (\Illuminate\Validation\ValidationException $e) {
                $this->addToAssertionCount(1);
            }
        }
        $a11y->refresh()->fill(['font_size' => 24, 'color_blindness_mode' => 'Protanopia'])->save();
        $this->assertSame('protanopia', $a11y->fresh()->color_blindness_mode);

        $lang = LanguagePreference::getOrCreateForUser($user->id);
        $this->assertSame('en', $lang->language);
        $this->assertFalse($lang->detectRTL());
        $this->assertArrayHasKey('language', LanguagePreference::validationRules());
        $lang->fill(['language' => 'AR-EG'])->save();
        $this->assertSame('ar', $lang->fresh()->language);
        $this->assertTrue($lang->fresh()->rtl_enabled);
        $this->assertTrue($lang->detectRTL());
        $this->assertTrue($lang->detectRTL('he'));
        $this->assertTrue($lang->detectRTL('ur'));
        $this->assertFalse($lang->detectRTL('en'));
        $this->assertSame('ar', $lang->toArray()['language']);

        foreach ([['language' => 'xx'], ['date_format' => 'DD-MM-YYYY'],
                  ['time_format' => '24h'], ['number_format' => 'space']] as $bad) {
            try {
                $lang->refresh()->fill($bad)->save();
                $this->fail('invalid language preference must be rejected: '.json_encode($bad));
            } catch (\Illuminate\Validation\ValidationException $e) {
                $this->addToAssertionCount(1);
            }
        }

        // Soft-deleted preference restores via getOrCreateForUser.
        $lang->delete();
        $restored = LanguagePreference::getOrCreateForUser($user->id);
        $this->assertSame($lang->id, $restored->id);
        $this->assertFalse($restored->trashed());
    }

    // Step 107: ApiKey/Webhook/WebhookDeliveryLog/AuditLog models.
    public function test_step107_developer_models(): void
    {
        $user = User::factory()->create();
        $organizer = Organizer::factory()->create(['user_id' => $user->id, 'userId' => $user->id]);

        [$apiKey, $raw] = ApiKey::createKey('test', (string) $organizer->id, ['events:read']);
        $this->assertTrue($apiKey->checkKey($raw));
        $this->assertFalse($apiKey->checkKey($raw.'x'));
        $this->assertSame($user->id, $apiKey->user->id);
        $this->assertSame($organizer->id, $apiKey->organizer->id);
        $this->assertSame(1, ApiKey::forOrganizer($organizer->id)->active()->count());
        $this->assertArrayNotHasKey('hashed_key', $apiKey->toArray());
        $this->assertNotSame('', ApiKey::generateKey());

        AuditLog::create([
            'user_id' => $user->id, 'action' => 'api_key_created',
            'target_type' => ApiKey::class, 'target_id' => $apiKey->id,
            'status' => 'success', 'metadata' => ['name' => 'test'],
        ]);
        $this->assertSame(1, $apiKey->auditLogs()->count());

        $apiKey->revoke();
        $this->assertFalse($apiKey->fresh()->checkKey($raw));
        $this->assertSame(0, ApiKey::forOrganizer($organizer->id)->active()->count());

        $webhook = Webhook::factory()->create(['organizer_id' => $organizer->id]);
        $this->assertSame($user->id, $webhook->user->id);
        $this->assertSame(1, Webhook::forOrganizer($organizer->id)->active()->count());
        $this->assertNotSame('', Webhook::generateSecret());
        $this->assertArrayNotHasKey('secret', $webhook->toArray());

        $log = WebhookDeliveryLog::factory()->create(['webhook_id' => $webhook->id, 'status' => 'success']);
        $this->assertSame($webhook->id, $log->webhook->id);
        $this->assertTrue($webhook->deliveryLogs->contains($log));
        $this->assertSame(1, WebhookDeliveryLog::byWebhook($webhook->id)->byStatus('success')->count());
        $this->assertIsArray($log->payload);
    }

    // Step 108: payment models (Paystack/Flutterwave; no Stripe).
    public function test_step108_payment_models(): void
    {
        $user = User::factory()->create();
        $method = PaymentMethod::factory()->create([
            'user_id' => $user->id, 'gateway' => 'paystack', 'is_default' => true,
            'gateway_payment_method_id' => 'AUTH_secret_equivalent',
            'details' => ['brand' => 'visa'],
        ]);
        $this->assertSame($user->id, $method->user->id);
        $this->assertTrue($method->isDefault());
        $this->assertSame(1, PaymentMethod::forUser($user->id)->count());
        $this->assertSame(['brand' => 'visa'], $method->details);
        $this->assertArrayNotHasKey('gateway_payment_method_id', $method->toArray());
        $this->assertArrayNotHasKey('authorization_token', $method->toArray());
        $this->assertSame($method->id, $user->getDefaultPaymentMethod()?->id);
        $this->assertTrue($user->paymentMethods->contains($method));
        $this->assertFalse($user->hasPaystackCustomer());
        $user->forceFill(['paystack_customer_code' => 'CUS_x'])->save();
        $this->assertTrue($user->fresh()->hasPaystackCustomer());

        // Immutable identity: user, gateway identifier, created_at.
        foreach ([
            ['user_id' => User::factory()->create()->id],
            ['gateway_payment_method_id' => 'AUTH_other'],
            ['created_at' => now()->subYear()],
        ] as $bad) {
            try {
                $method->refresh()->forceFill($bad)->save();
                $this->fail('immutable payment method field must be rejected: '.json_encode(array_keys($bad)));
            } catch (\Illuminate\Validation\ValidationException $e) {
                $this->addToAssertionCount(1);
            }
        }

        // Soft delete works and default promotion does not error.
        $method->refresh()->delete();
        $this->assertTrue($method->trashed());
        $this->assertSame(0, PaymentMethod::forUser($user->id)->count());

        $organizer = Organizer::factory()->create(['user_id' => $user->id, 'userId' => $user->id]);
        $this->assertFalse($organizer->isPaystackConnected());
        $this->assertSame('not_connected', $organizer->getPaystackConnectionStatus());
        $organizer->forceFill([
            'paystack_connect_status' => 'enabled', 'paystack_subaccount_code' => 'ACCT_x',
        ])->save();
        $this->assertTrue($organizer->fresh()->isPaystackConnected());
        $this->assertSame('enabled', $organizer->fresh()->getPaystackConnectionStatus());
        $this->assertFalse($organizer->fresh()->isFlutterwaveConnected());
    }
}

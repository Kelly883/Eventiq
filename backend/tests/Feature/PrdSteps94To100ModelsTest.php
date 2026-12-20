<?php

namespace Tests\Feature;

use App\Features\CheckIn\Models\AuditLog as CheckInAuditLog;
use App\Features\CheckIn\Models\FraudEvent as CheckInFraudEvent;
use App\Features\Checkout\DTOs\QRCodePayload;
use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Delivery\Models\DeliveryPreference;
use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Features\EmailNotifications\Requests\StoreEmailTemplateRequest;
use App\Features\Fraud\Models\FraudEvent;
use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Models\PushNotificationTemplate;
use App\Http\Resources\TicketResource;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Validator;
use Tests\TestCase;

/** PRD steps 94-100: model/type contract gaps and regressions. */
class PrdSteps94To100ModelsTest extends TestCase
{
    use RefreshDatabase;

    // Step 94
    public function test_fraud_event_reviewed_by_user_and_scopes(): void
    {
        $reviewer = User::factory()->create();
        $high = FraudEvent::factory()->create([
            'status' => 'approved', 'risk_score' => 95, 'risk_level' => 'low', // stale level
            'reviewed_by' => $reviewer->id, 'reviewed_at' => now(),
            'fraud_factors' => [['code' => 'velocity_exceeded', 'label' => 'V', 'points' => 10]],
        ]);
        FraudEvent::factory()->create(['status' => 'pending', 'risk_score' => 10, 'risk_level' => 'high']);
        FraudEvent::factory()->create(['status' => 'confirmed_fraud', 'risk_score' => 50]);

        $this->assertSame($reviewer->id, $high->reviewedByUser->id);
        $this->assertSame('red', $high->getRiskLevelBadgeColor());
        $this->assertSame('95.00', $high->getFormattedRiskScore());
        $this->assertIsArray($high->fresh()->fraud_factors);
        // Score-based scopes ignore the stale stored risk_level.
        $this->assertTrue(FraudEvent::highRisk()->whereKey($high->id)->exists());
        $this->assertSame(1, FraudEvent::lowRisk()->count());
        $this->assertSame(1, FraudEvent::mediumRisk()->count());
        $this->assertSame(1, FraudEvent::flagged()->count());
        $this->assertSame(1, FraudEvent::reviewed()->count());
        $this->assertSame(1, FraudEvent::rejected()->count()); // legacy confirmed_fraud
        $this->assertSame(3, FraudEvent::createdInDateRange(now()->subDay(), now()->addDay())->count());
    }

    // Step 95
    public function test_delivery_models(): void
    {
        $user = User::factory()->create();
        $failed = DeliveryEvent::factory()->create(['user_id' => $user->id, 'status' => 'failed', 'attempt_count' => 1, 'max_attempts' => 3]);
        $sent = DeliveryEvent::factory()->create(['user_id' => $user->id, 'status' => 'sent', 'attempt_count' => 1, 'max_attempts' => 3]);
        $this->assertTrue($failed->canRetry());
        $this->assertFalse($sent->canRetry()); // never re-send delivered mail
        $this->assertSame('red', $failed->getStatusBadgeColor());
        $this->assertSame('green', $sent->getStatusBadgeColor());
        $this->assertSame(2, DeliveryEvent::forUser($user->id)->count());
        $this->assertSame(1, DeliveryEvent::byStatus('failed')->count());
        $this->assertNotNull($failed->ticket);

        $pref = new DeliveryPreference();
        $pref->fill(['user_id' => $user->id, 'email_enabled' => true, 'sms_enabled' => false,
            'dashboard_enabled' => true, 'push_enabled' => true, 'preferred_channel' => 'dashboard',
            'email_verified' => true, 'phone_verified' => true]);
        // Verified flags are guarded against mass assignment.
        $this->assertEmpty($pref->email_verified);
        $this->assertEmpty($pref->phone_verified);
        $this->assertSame(['email', 'dashboard', 'push'], $pref->getEnabledMethods());
        $this->assertSame('verified', $pref->getPrimaryMethodStatus());
        $this->assertSame('unverified', $pref->getBackupMethodStatus());
    }

    // Steps 96-97
    public function test_ticket_delivery_accessors_qr_helpers_and_resource(): void
    {
        $ticket = Ticket::factory()->create(['status' => 'valid', 'checked_in' => false, 'checked_in_at' => null]);
        DeliveryEvent::factory()->create(['ticket_id' => $ticket->id, 'status' => 'pending', 'channel' => 'email', 'created_at' => now()->subHour()]);
        DeliveryEvent::factory()->create(['ticket_id' => $ticket->id, 'status' => 'delivered', 'channel' => 'sms', 'delivered_at' => now()]);

        $this->assertSame('delivered', $ticket->delivery_status);
        $this->assertSame('sms', $ticket->delivery_method);
        $this->assertNotNull($ticket->delivery_timestamp);

        $ticket->load(['event', 'ticketTier', 'deliveryEvents']);
        $data = (new TicketResource($ticket))->toArray(request());
        $this->assertSame('delivered', $data['deliveryStatus']);
        $this->assertIsString($data['eventDate']);
        $this->assertSame($ticket->event->title, $data['eventTitle']);

        $this->assertFalse($ticket->isCheckedIn());
        $ticket->checked_in = true; // offline/manual marker, no timestamp
        $this->assertTrue($ticket->isCheckedIn());
        $this->assertSame('checked_in', $ticket->getQrStatus());
        $ticket->checked_in = false;
        $ticket->status = 'purged';
        $this->assertSame('void', $ticket->getQrStatus());

        $ticket->status = 'valid';
        $ticket->save();
        $before = (int) $ticket->qr_code_scanned_count;
        $ticket->incrementScanCount();
        $this->assertSame($before + 1, (int) $ticket->fresh()->qr_code_scanned_count);
        $this->assertNotNull($ticket->fresh()->last_qr_scan_at);

        // created_at immutable
        $created = $ticket->fresh()->created_at;
        $ticket->forceFill(['created_at' => now()->addYear()])->save();
        $this->assertTrue($created->equalTo($ticket->fresh()->created_at));
    }

    public function test_qr_payload_dto_validation(): void
    {
        $payload = QRCodePayload::fromArray([
            'ticketId' => 't1', 'eventId' => 'e1', 'userId' => 'u1',
            'email' => 'a@b.c', 'tier' => 'GA', 'expiresAt' => now()->addHour()->toIso8601String(),
        ]);
        $this->assertSame('t1', $payload->ticketId);
        $this->assertSame('t1', $payload->toArray()['ticket_id']);

        $this->expectException(\InvalidArgumentException::class);
        QRCodePayload::fromArray(['ticket_id' => 't1']);
    }

    // Step 98
    public function test_checkin_models(): void
    {
        $ticket = Ticket::factory()->create(['status' => 'valid', 'checked_in' => false]);
        $fraud = CheckInFraudEvent::create([
            'ticket_id' => $ticket->id, 'event_id' => $ticket->event_id,
            'fraud_type' => 'duplicate_checkin', 'detected_at' => now(), 'risk_level' => 'high',
        ]);
        $this->assertTrue($fraud->isDuplicate());
        $this->assertSame($ticket->id, $fraud->ticket->id); // canonical Ticket class
        $this->assertSame($ticket->event_id, $fraud->event->id);
        $this->assertFalse($ticket->canCheckIn()); // blocking fraud hold (status default pending)

        $log = CheckInAuditLog::create([
            'action' => 'check_in', 'target_type' => 'ticket', 'target_id' => $ticket->id,
            'metadata' => ['event_id' => $ticket->event_id],
        ]);
        $this->assertSame((string) $ticket->event_id, $log->event_id);
        $this->assertSame($ticket->id, $log->ticket_id);
        $this->assertSame(['event_id' => $ticket->event_id], $log->details);
        $this->assertSame($ticket->event_id, $log->eventRecord()?->id);
        $this->assertSame(1, CheckInAuditLog::byEvent($ticket->event_id)->count());
        $this->assertSame(1, CheckInAuditLog::byAction('check_in')->count());
    }

    // Step 99
    public function test_email_template_model_and_validation(): void
    {
        $template = new EmailTemplate([
            'name' => 'Welcome', 'type' => 'welcome', 'subject' => 'Hi',
            'html_body' => '<p onclick="x()">Hi<script>alert(1)</script></p>',
            'variables' => ['user.name', 42, ''],
            'is_active' => true,
        ]);
        $this->assertStringNotContainsString('<script', $template->html_body);
        $this->assertStringNotContainsString('onclick', $template->html_body);
        $this->assertSame(['user.name'], $template->getAvailableVariables());
        $this->assertFalse($template->validateVariables()); // non-string entry, no TypeError
        $this->assertTrue($template->isActive());

        $rules = (new StoreEmailTemplateRequest())->rules();
        $noBody = Validator::make(['name' => 'N', 'type' => 'welcome', 'subject' => 'S'], $rules);
        $this->assertTrue($noBody->fails());
        $this->assertArrayHasKey('html_body', $noBody->errors()->toArray());
        $withBody = Validator::make(
            ['name' => 'N', 'type' => 'welcome', 'subject' => 'S', 'html_body' => '<p>x</p>'], $rules);
        $this->assertFalse($withBody->fails());
    }

    // Step 100
    public function test_push_models(): void
    {
        $user = User::factory()->create();
        $device = PushNotificationDevice::create([
            'user_id' => $user->id, 'token' => 'tok-' . uniqid(),
            'provider' => 'fcm', 'device_type' => 'android',
        ]);
        $this->assertSame($user->id, $device->user->id);
        $this->assertSame(1, PushNotificationDevice::forUser($user->id)->active()->count());
        $device->recordError('boom');
        $this->assertSame(1, (int) $device->fresh()->error_count);
        $device->token = null; // must not TypeError
        $this->assertNull($device->token_hash);
        $device->delete();
        $this->assertSame(0, PushNotificationDevice::forUser($user->id)->active()->count());
        $this->assertSame(1, PushNotificationDevice::withTrashed()->forUser($user->id)->count());

        $template = new PushNotificationTemplate([
            'name' => 'W', 'type' => 'welcome', 'title' => 'Hi {{user.name}}',
            'body' => 'See {{event.title}}', 'variables' => ['user.name', 'event.title'], 'is_active' => true,
        ]);
        $parts = $template->renderParts(['user' => ['name' => 'John'], 'event.title' => 'Gig']);
        $this->assertSame('Hi John', $parts['title']);
        $this->assertSame('See Gig', $parts['body']);

        $prefs = new DeliveryPreferences([
            'push_notifications_enabled' => true, 'push_order_confirmation' => true,
            'push_promotional_offers' => false,
        ]);
        $this->assertTrue($prefs->isNotificationTypeEnabled('order_confirmation'));
        $this->assertFalse($prefs->isNotificationTypeEnabled('promotional_offers'));
        $this->assertFalse($prefs->isNotificationTypeEnabled('nonsense'));
    }
}

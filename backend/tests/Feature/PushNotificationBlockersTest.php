<?php

namespace Tests\Feature;

use App\Features\PushNotifications\Models\DeliveryPreferences;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Features\PushNotifications\Models\PushNotificationHistory;
use App\Features\PushNotifications\Models\PushNotificationTemplate;
use App\Features\PushNotifications\Services\PushNotificationService;
use App\Models\User;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Kreait\Firebase\Contract\Messaging;
use Mockery;
use Tests\TestCase;

/**
 * Regression tests for the push-notification blockers fixed 2026-12-16:
 * history gateway_response cast + failure-safe recording, rendered
 * test-send, template rendering edge cases, soft-delete
 * re-registration, history FK types, preferences enforcement.
 */
class PushNotificationBlockersTest extends TestCase
{
    use RefreshDatabase;

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        Mockery::close();
        parent::tearDown();
    }

    private function messagingMock(bool $shouldThrow = false): Messaging
    {
        $messaging = Mockery::mock(Messaging::class);
        if ($shouldThrow) {
            $messaging->shouldReceive('send')->andThrow(new \RuntimeException('gateway down'));
        } else {
            $messaging->shouldReceive('send')->andReturn(['name' => 'projects/x/messages/1']);
        }

        return $messaging;
    }

    private function service(bool $shouldThrow = false): PushNotificationService
    {
        return new PushNotificationService($this->messagingMock($shouldThrow));
    }

    // ------------------------------------------------------------------
    // Template rendering
    // ------------------------------------------------------------------

    public function test_template_render_flat_and_nested_variables(): void
    {
        $template = new PushNotificationTemplate([
            'title' => 'Hi {{user.name}}',
            'body' => 'Your ticket for {{ event.title }} is ready.',
        ]);

        $this->assertSame(
            'Hi John: Your ticket for Lagos Tech Fest is ready.',
            $template->render(['user.name' => 'John', 'event' => ['title' => 'Lagos Tech Fest']])
        );
        $this->assertSame(
            ['title' => 'Hi John', 'body' => 'Your ticket for Lagos Tech Fest is ready.'],
            $template->renderParts(['user' => ['name' => 'John'], 'event.title' => 'Lagos Tech Fest'])
        );
    }

    public function test_template_render_defaults_and_missing_variables(): void
    {
        $template = new PushNotificationTemplate([
            'title' => 'Hi {{user.name:Guest}}',
            'body' => 'Event: {{event.title}} at {{time:12:30}}',
        ]);

        // Missing -> default where given, empty otherwise; never literal.
        $this->assertSame('Hi Guest: Event:  at 12:30', $template->render([]));
        // Provided value wins over default; null falls back to default.
        $this->assertSame(
            'Hi John: Event: Fest at 12:30',
            $template->render(['user.name' => 'John', 'event.title' => 'Fest', 'time' => null])
        );
    }

    public function test_template_render_edge_cases_do_not_crash_or_escape(): void
    {
        $template = new PushNotificationTemplate([
            'title' => '{{a}} {{b}} {{c}} {{d}}',
            'body' => '{{e}}',
        ]);

        $rendered = $template->render([
            'a' => 'A & B <b>"quoted"</b>',   // plain text: no HTML escaping
            'b' => true,                       // bool renders sensibly
            'c' => ['nested' => 'array'],      // non-scalar: empty, no crash
            'd' => '{{e}}',                    // placeholder injection: literal
            'e' => 'real',
        ]);

        $this->assertSame('A & B <b>"quoted"</b> true  {{e}}: real', $rendered);
    }

    // ------------------------------------------------------------------
    // Sending + history
    // ------------------------------------------------------------------

    public function test_send_to_token_records_history_with_array_gateway_response(): void
    {
        $user = User::factory()->create();
        $device = PushNotificationDevice::factory()->create(['user_id' => $user->id]);

        $sent = $this->service()->sendToToken($device->getDecryptedToken(), 'Title', 'Body', ['k' => 'v']);

        $this->assertTrue($sent);
        $history = PushNotificationHistory::first();
        $this->assertNotNull($history);
        $this->assertSame($user->id, $history->user_id);
        $this->assertSame($device->id, $history->device_id);
        $this->assertSame(['provider' => 'firebase'], $history->gateway_response);
        $this->assertSame('sent', $history->status);
    }

    public function test_send_to_unknown_token_records_history_with_null_user(): void
    {
        $sent = $this->service()->sendToToken('unknown-token-xyz', 'Title', 'Body');

        $this->assertTrue($sent);
        $history = PushNotificationHistory::first();
        $this->assertNotNull($history);
        $this->assertNull($history->user_id);
        $this->assertNull($history->device_id);
    }

    public function test_gateway_failure_records_failed_history(): void
    {
        $user = User::factory()->create();
        $device = PushNotificationDevice::factory()->create(['user_id' => $user->id]);

        $sent = $this->service(shouldThrow: true)
            ->sendToToken($device->getDecryptedToken(), 'Title', 'Body');

        $this->assertFalse($sent);
        $history = PushNotificationHistory::first();
        $this->assertSame('failed', $history->status);
        $this->assertSame('gateway down', $history->error_message);
        $this->assertSame(['provider' => 'firebase', 'error' => 'gateway down'], $history->gateway_response);
    }

    public function test_history_write_failure_does_not_mask_send_result(): void
    {
        $user = User::factory()->create();
        $device = PushNotificationDevice::factory()->create(['user_id' => $user->id]);
        Schema::drop('push_notification_history');

        // Successful send stays successful even though history cannot be written.
        $this->assertTrue(
            $this->service()->sendToToken($device->getDecryptedToken(), 'Title', 'Body')
        );
        // Failed send stays a clean false, not an exception from the catch block.
        $this->assertFalse(
            $this->service(shouldThrow: true)->sendToToken($device->getDecryptedToken(), 'Title', 'Body')
        );
    }

    public function test_test_endpoint_sends_rendered_template(): void
    {
        $user = User::factory()->create(['emailVerified' => true]);
        PushNotificationDevice::factory()->create(['user_id' => $user->id]);
        $template = PushNotificationTemplate::factory()->create([
            'title' => 'Hi {{user.name}}',
            'body' => 'See you at {{event.title}}',
            'is_active' => true,
        ]);

        $captured = null;
        $messaging = Mockery::mock(Messaging::class);
        $messaging->shouldReceive('send')
            ->once()
            ->with(Mockery::on(function ($message) use (&$captured) {
                $captured = $message->jsonSerialize();

                return true;
            }))
            ->andReturn(['name' => 'projects/x/messages/1']);
        $this->app->instance(PushNotificationService::class, new PushNotificationService($messaging));

        $response = $this->actingAs($user, 'sanctum')->postJson('/api/push-notifications/test', [
            'template_id' => $template->id,
            'variables' => ['user.name' => 'John', 'event.title' => 'Lagos Tech Fest'],
        ]);

        $response->assertOk();
        $this->assertSame('Hi John', $captured['notification']['title']);
        $this->assertSame('See you at Lagos Tech Fest', $captured['notification']['body']);
    }

    // ------------------------------------------------------------------
    // Soft-delete re-registration
    // ------------------------------------------------------------------

    public function test_reregistering_soft_deleted_token_restores_and_reassigns(): void
    {
        $user = User::factory()->create();
        $other = User::factory()->create();
        $service = $this->service();

        $device = $service->registerDevice($user->id, 'token-abc', 'fcm', 'android');
        $service->unregisterDevice('token-abc');
        $this->assertSoftDeleted('push_notification_devices', ['id' => $device->id]);

        $restored = $service->registerDevice($other->id, 'token-abc', 'fcm', 'ios');

        $this->assertSame($device->id, $restored->id);
        $this->assertSame($other->id, $restored->user_id);
        $this->assertSame('ios', $restored->device_type);
        $this->assertNull($restored->deleted_at);
        $this->assertDatabaseCount('push_notification_devices', 1);
    }

    public function test_token_rotation_with_previous_token(): void
    {
        $user = User::factory()->create();
        $service = $this->service();

        $old = $service->registerDevice($user->id, 'old-token', 'fcm', 'android');
        $new = $service->registerDevice($user->id, 'new-token', 'fcm', 'android', previousToken: 'old-token');

        $this->assertSoftDeleted('push_notification_devices', ['id' => $old->id]);
        $this->assertNull($new->deleted_at);

        // Rotating back to the previous token restores it instead of 500ing.
        $back = $service->registerDevice($user->id, 'old-token', 'fcm', 'android', previousToken: 'new-token');
        $this->assertSame($old->id, $back->id);
        $this->assertNull($back->deleted_at);
        $this->assertSoftDeleted('push_notification_devices', ['id' => $new->id]);
    }

    public function test_preferences_endpoint_restores_soft_deleted_row(): void
    {
        $user = User::factory()->create(['emailVerified' => true]);
        $preferences = DeliveryPreferences::factory()->create([
            'user_id' => $user->id,
            'push_promotional_offers' => true,
        ]);
        $preferences->delete();
        $this->assertSoftDeleted('delivery_preferences', ['id' => $preferences->id]);

        $response = $this->actingAs($user, 'sanctum')->getJson('/api/push-notifications/preferences');

        $response->assertOk();
        $this->assertDatabaseCount('delivery_preferences', 1);
        $restored = DeliveryPreferences::first();
        $this->assertNotNull($restored);
        $this->assertTrue((bool) $restored->push_promotional_offers);
    }

    public function test_delivery_preferences_factory_and_user_relations(): void
    {
        $user = User::factory()->create();
        $preferences = DeliveryPreferences::factory()->create(['user_id' => $user->id]);
        $device = PushNotificationDevice::factory()->create(['user_id' => $user->id]);

        $this->assertSame($preferences->id, $user->deliveryPreferences->id);
        $this->assertTrue($user->pushNotificationDevices->contains('id', $device->id));
    }

    // ------------------------------------------------------------------
    // History schema
    // ------------------------------------------------------------------

    public function test_history_device_and_template_foreign_keys(): void
    {
        $user = User::factory()->create();
        $device = PushNotificationDevice::factory()->create(['user_id' => $user->id]);
        $template = PushNotificationTemplate::factory()->create();

        $history = PushNotificationHistory::create([
            'user_id' => $user->id,
            'device_id' => $device->id,
            'template_id' => $template->id,
            'title' => 'T',
            'body' => 'B',
            'status' => 'sent',
            'sent_at' => now(),
            'gateway_response' => ['provider' => 'firebase'],
        ]);

        $this->assertSame($device->id, $history->device->id);
        $this->assertSame($template->id, $history->template->id);

        // Hard-deleting the device/template nulls the FKs, keeps history.
        $device->forceDelete();
        $template->forceDelete();
        $history->refresh();
        $this->assertNull($history->device_id);
        $this->assertNull($history->template_id);

        if (DB::getDriverName() === 'sqlite') {
            $columns = collect(DB::select('PRAGMA table_info(push_notification_history)'))
                ->keyBy('name');
            $this->assertSame('varchar', strtolower($columns['device_id']->type));
            $this->assertSame(0, (int) $columns['user_id']->notnull);
        }
    }

    // ------------------------------------------------------------------
    // Preferences enforcement
    // ------------------------------------------------------------------

    public function test_send_to_user_without_preferences_record_is_allowed(): void
    {
        $user = User::factory()->create();
        PushNotificationDevice::factory()->create(['user_id' => $user->id]);

        $result = $this->service()->sendToUser($user->id, 'T', 'B', [], type: 'order_confirmation');

        $this->assertSame(1, $result['sent']);
        $this->assertSame(0, $result['skipped']);
    }

    public function test_send_to_user_respects_disabled_type_and_master_switch(): void
    {
        $user = User::factory()->create();
        PushNotificationDevice::factory()->create(['user_id' => $user->id]);
        DeliveryPreferences::factory()->create([
            'user_id' => $user->id,
            'push_notifications_enabled' => true,
            'push_promotional_offers' => false,
            'push_order_confirmation' => true,
        ]);

        $messaging = Mockery::mock(Messaging::class);
        $messaging->shouldNotReceive('send');
        $service = new PushNotificationService($messaging);

        $result = $service->sendToUser($user->id, 'T', 'B', [], type: 'promotional');
        $this->assertSame(0, $result['sent']);
        $this->assertSame(1, $result['skipped']);
        $this->assertSame('type_disabled', $result['skip_reason']);

        DeliveryPreferences::where('user_id', $user->id)
            ->update(['push_notifications_enabled' => false]);
        $result = $service->sendToUser($user->id, 'T', 'B', [], type: 'order_confirmation');
        $this->assertSame('preferences_disabled', $result['skip_reason']);
        $this->assertSame(1, $result['skipped']);
    }

    public function test_send_to_user_respects_quiet_hours(): void
    {
        Carbon::setTestNow(Carbon::parse('2026-12-16 23:30:00', 'UTC'));

        $user = User::factory()->create();
        PushNotificationDevice::factory()->create(['user_id' => $user->id]);
        DeliveryPreferences::factory()->quietHours('22:00', '07:00', 'UTC')
            ->create(['user_id' => $user->id]);

        $messaging = Mockery::mock(Messaging::class);
        $messaging->shouldNotReceive('send');
        $result = (new PushNotificationService($messaging))
            ->sendToUser($user->id, 'T', 'B', [], type: 'event_reminder');

        $this->assertSame(0, $result['sent']);
        $this->assertSame('quiet_hours', $result['skip_reason']);

        // Bypass (explicit test sends) ignores quiet hours.
        $result = $this->service()->sendToUser(
            $user->id, 'T', 'B', [], type: 'event_reminder', bypassPreferences: true
        );
        $this->assertSame(1, $result['sent']);
    }

    public function test_send_to_user_respects_daily_cap(): void
    {
        $user = User::factory()->create();
        PushNotificationDevice::factory()->count(2)->create(['user_id' => $user->id]);
        DeliveryPreferences::factory()->create([
            'user_id' => $user->id,
            'max_daily_notifications' => 1,
        ]);

        // One already sent today: cap reached, everything skipped.
        PushNotificationHistory::create([
            'user_id' => $user->id,
            'title' => 'Earlier',
            'body' => 'B',
            'status' => 'sent',
            'sent_at' => now(),
        ]);

        $messaging = Mockery::mock(Messaging::class);
        $messaging->shouldNotReceive('send');
        $result = (new PushNotificationService($messaging))
            ->sendToUser($user->id, 'T', 'B', [], type: 'order_confirmation');

        $this->assertSame(0, $result['sent']);
        $this->assertSame(2, $result['skipped']);
        $this->assertSame('daily_cap', $result['skip_reason']);
    }

    public function test_send_to_user_daily_cap_limits_multi_device_sends(): void
    {
        $user = User::factory()->create();
        PushNotificationDevice::factory()->count(3)->create(['user_id' => $user->id]);
        DeliveryPreferences::factory()->create([
            'user_id' => $user->id,
            'max_daily_notifications' => 2,
        ]);

        $result = $this->service()->sendToUser($user->id, 'T', 'B', [], type: 'order_confirmation');

        $this->assertSame(2, $result['sent']);
        $this->assertSame(1, $result['skipped']);
        $this->assertSame('daily_cap', $result['skip_reason']);
        $this->assertSame(3, $result['total_devices']);
    }

    public function test_send_to_token_respects_preferences_and_reports_skip_reason(): void
    {
        $user = User::factory()->create();
        $device = PushNotificationDevice::factory()->create(['user_id' => $user->id]);
        DeliveryPreferences::factory()->disabled()->create(['user_id' => $user->id]);

        $messaging = Mockery::mock(Messaging::class);
        $messaging->shouldNotReceive('send');
        $service = new PushNotificationService($messaging);

        $this->assertFalse($service->sendToToken($device->getDecryptedToken(), 'T', 'B'));
        $this->assertSame('preferences_disabled', $service->lastSkipReason);
    }
}

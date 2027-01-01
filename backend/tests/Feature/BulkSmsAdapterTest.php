<?php

namespace Tests\Feature;

use App\Services\TicketDeliveryService;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * BulkSMS Nigeria adapter (TICKET_DELIVERY_SMS_PROVIDER=bulksms) with
 * Termii kept as the default/backward-compatible provider. All HTTP
 * is faked - no real SMS is ever sent from tests.
 */
class BulkSmsAdapterTest extends TestCase
{
    private function service(): TicketDeliveryService
    {
        return app(TicketDeliveryService::class);
    }

    private function useBulkSms(?string $token = 'test-token', ?string $sender = 'Eventiq'): void
    {
        Config::set('ticket-delivery.sms.provider', 'bulksms');
        Config::set('ticket-delivery.sms.bulksms.api_key', $token);
        Config::set('ticket-delivery.sms.bulksms.base_url', 'https://www.bulksmsnigeria.com');
        Config::set('ticket-delivery.sms.bulksms.gateway', 'direct-corporate');
        Config::set('ticket-delivery.sms.sender_id', $sender);
    }

    public function test_bulksms_send_uses_bearer_token_corporate_gateway_and_normalised_number(): void
    {
        $this->useBulkSms();
        Http::fake(['*' => Http::response([
            'status' => 'success',
            'data' => ['id' => 'bulk-123'],
        ], 200)]);

        $this->assertTrue($this->service()->smsConfigured());
        $result = $this->service()->sendViaSms('+2348012345678', 'Your code is 123456');

        $this->assertSame(['sent' => true, 'message_id' => 'bulk-123'], $result);
        Http::assertSent(function ($request) {
            return $request->url() === 'https://www.bulksmsnigeria.com/api/v2/sms'
                && $request->hasHeader('Authorization', 'Bearer test-token')
                && $request['from'] === 'Eventiq'
                // BulkSMS Nigeria wants 234..., not +234...
                && $request['to'] === '2348012345678'
                && $request['body'] === 'Your code is 123456'
                && $request['gateway'] === 'direct-corporate';
        });
    }

    public function test_bulksms_http_200_error_payload_is_not_reported_as_sent(): void
    {
        $this->useBulkSms();
        Http::fake(['*' => Http::response([
            'status' => 'error',
            'message' => 'Sender ID not approved',
        ], 200)]);

        $result = $this->service()->sendViaSms('+2348012345678', 'Your code is 123456');

        $this->assertSame(['sent' => false, 'reason' => 'provider_error'], $result);
    }

    public function test_bulksms_http_failure_is_provider_error(): void
    {
        $this->useBulkSms();
        Http::fake(['*' => Http::response(['message' => 'Unauthenticated'], 401)]);

        $result = $this->service()->sendViaSms('+2348012345678', 'Your code is 123456');

        $this->assertSame(['sent' => false, 'reason' => 'provider_error'], $result);
    }

    public function test_bulksms_without_token_or_sender_is_not_configured_and_sends_nothing(): void
    {
        Http::fake();

        $this->useBulkSms(token: null);
        $this->assertFalse($this->service()->smsConfigured());
        $this->assertSame(
            ['sent' => false, 'reason' => 'not_configured'],
            $this->service()->sendViaSms('+2348012345678', 'Your code is 123456')
        );

        $this->useBulkSms(sender: null);
        $this->assertFalse($this->service()->smsConfigured());
        $this->assertSame(
            ['sent' => false, 'reason' => 'not_configured'],
            $this->service()->sendViaSms('+2348012345678', 'Your code is 123456')
        );

        Http::assertNothingSent();
    }

    public function test_termii_remains_default_and_legacy_flat_key_still_works(): void
    {
        Config::set('ticket-delivery.sms.provider', 'termii');
        Config::set('ticket-delivery.sms.termii.api_key', null);
        Config::set('ticket-delivery.sms.api_key', 'termii-test-key');
        Config::set('ticket-delivery.sms.sender_id', 'Eventiq');
        Http::fake(['*' => Http::response(['message_id' => 'termii-1'], 200)]);

        $this->assertTrue($this->service()->smsConfigured());
        $result = $this->service()->sendViaSms('+2348012345678', 'Your code is 123456');

        $this->assertSame(['sent' => true, 'message_id' => 'termii-1'], $result);
        Http::assertSent(function ($request) {
            return str_ends_with($request->url(), '/api/sms/send')
                && $request['api_key'] === 'termii-test-key'
                && $request['to'] === '+2348012345678'
                && $request['sms'] === 'Your code is 123456'
                && $request['channel'] === 'dnd';
        });
    }

    public function test_unknown_provider_fails_closed(): void
    {
        Config::set('ticket-delivery.sms.provider', 'carrier-pigeon');
        Config::set('ticket-delivery.sms.sender_id', 'Eventiq');
        Http::fake();

        $this->assertFalse($this->service()->smsConfigured());
        $this->assertSame(
            ['sent' => false, 'reason' => 'unknown_provider'],
            $this->service()->sendViaSms('+2348012345678', 'Your code is 123456')
        );
        Http::assertNothingSent();
    }
}

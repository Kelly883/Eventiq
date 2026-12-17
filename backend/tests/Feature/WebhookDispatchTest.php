<?php

namespace Tests\Feature;

use App\Features\ApiKeys\Jobs\DeliverWebhookJob;
use App\Features\ApiKeys\Services\WebhookDispatcher;
use App\Features\ApiKeys\Services\WebhookHttpClient;
use App\Models\Organizer;
use App\Models\Webhook;
use App\Models\WebhookDeliveryLog;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Tests\TestCase;

class WebhookDispatchTest extends TestCase
{
    use RefreshDatabase;

    private function webhook(Organizer $organizer, array $events = ['order.created'], array $attrs = []): Webhook
    {
        return Webhook::factory()->for($organizer)->create(array_merge([
            'url' => 'https://93.184.216.34/hook',
            'subscribed_events' => $events,
        ], $attrs));
    }

    public function test_dispatch_fans_out_only_to_subscribed_active_webhooks(): void
    {
        Queue::fake();
        $organizer = Organizer::factory()->create();
        $other = Organizer::factory()->create();
        $this->webhook($organizer, ['order.created']);
        $this->webhook($organizer, ['ticket.issued']);
        $this->webhook($organizer, ['order.created'], ['status' => 'inactive']);
        $this->webhook($other, ['order.created']);

        $queued = app(WebhookDispatcher::class)->dispatch('order.created', $organizer->id, ['order_id' => 'x']);

        $this->assertSame(1, $queued);
        Queue::assertPushed(DeliverWebhookJob::class, 1);
    }

    public function test_delivery_is_signed_and_logged(): void
    {
        $organizer = Organizer::factory()->create();
        $webhook = $this->webhook($organizer);
        $captured = null;
        Http::fake(function ($request) use (&$captured) {
            $captured = $request;

            return Http::response('ok', 200);
        });

        app(WebhookDispatcher::class)->dispatch('order.created', $organizer->id, ['order_id' => 'abc']);

        $log = WebhookDeliveryLog::first();
        $this->assertNotNull($log);
        $this->assertSame('success', $log->status);
        $this->assertSame(200, $log->response_code);
        $this->assertSame(1, $log->attempt_number);
        $this->assertNotNull($log->event_id);

        $body = $captured->body();
        $timestamp = $captured->header('X-Eventiq-Timestamp')[0];
        $signature = $captured->header('X-Eventiq-Signature')[0];
        $this->assertStringStartsWith('sha256=', $signature);
        $this->assertTrue($webhook->fresh()->isValidSignature($body, $signature, (int) $timestamp));
        $this->assertFalse($webhook->fresh()->isValidSignature($body.'x', $signature, (int) $timestamp));
        $this->assertSame('order.created', $captured->header('X-Eventiq-Event')[0]);
        $payload = json_decode($body, true);
        $this->assertSame($log->event_id, $payload['id']);
        $this->assertSame('abc', $payload['data']['order_id']);
        $this->assertSame(0, $webhook->fresh()->failure_count);
        $this->assertNotNull($webhook->fresh()->last_success_at);
    }

    public function test_dispatch_is_idempotent_per_event(): void
    {
        Http::fake(['*' => Http::response('ok', 200)]);
        $organizer = Organizer::factory()->create();
        $this->webhook($organizer);
        $dispatcher = app(WebhookDispatcher::class);

        $this->assertSame(1, $dispatcher->dispatch('order.created', $organizer->id, [], 'evt-fixed-id'));
        $this->assertSame(0, $dispatcher->dispatch('order.created', $organizer->id, [], 'evt-fixed-id'));
        $this->assertSame(1, WebhookDeliveryLog::count());
    }

    public function test_ssrf_blocks_private_metadata_http_and_redirect_to_private(): void
    {
        $client = app(WebhookHttpClient::class);
        foreach ([
            'https://169.254.169.254/latest/meta-data/',
            'https://127.0.0.1/hook',
            'https://10.0.0.5/hook',
            'https://[::1]/hook',
            'https://[::ffff:127.0.0.1]/hook',
            'http://93.184.216.34/hook',
            'ftp://93.184.216.34/hook',
            'https://localhost/hook',
        ] as $url) {
            $this->assertFalse($client->validateUrl($url)['ok'], $url);
            $this->assertFalse(Webhook::validateUrl($url), $url);
        }
        $this->assertTrue($client->validateUrl('https://93.184.216.34/hook')['ok']);

        // Hostname resolving (A or AAAA) to a private address is blocked.
        $rebinding = new WebhookHttpClient(fn () => ['93.184.216.34', '10.0.0.1']);
        $this->assertFalse($rebinding->validateUrl('https://hooks.example.com/x')['ok']);

        // Redirect from a public URL to metadata IP is re-validated + blocked.
        Http::fake([
            '93.184.216.34/*' => Http::response('', 302, ['Location' => 'https://169.254.169.254/latest/']),
            '*' => Http::response('should not reach', 200),
        ]);
        $result = $client->post('https://93.184.216.34/hook', '{}', [], 5);
        $this->assertNull($result['status']);
        $this->assertStringContainsString('private', $result['error']);
        Http::assertSentCount(1);
    }

    public function test_retry_backoff_logs_each_attempt_then_succeeds(): void
    {
        Queue::fake();
        $organizer = Organizer::factory()->create();
        $webhook = $this->webhook($organizer);
        Http::fake(['*' => Http::sequence()->push('err', 500)->push('ok', 200)]);

        (new DeliverWebhookJob($webhook->id, 'evt-1', 'order.created', ['id' => 'evt-1'], 1))
            ->handle(app(WebhookHttpClient::class));

        $this->assertSame('failed', WebhookDeliveryLog::first()->status);
        Queue::assertPushed(DeliverWebhookJob::class, function ($job) {
            return $job->attempt === 2 && $job->delay !== null;
        });
        // Terminal failure not yet counted toward auto-disable.
        $this->assertSame(0, $webhook->fresh()->failure_count);

        (new DeliverWebhookJob($webhook->id, 'evt-1', 'order.created', ['id' => 'evt-1'], 2))
            ->handle(app(WebhookHttpClient::class));
        $this->assertSame(2, WebhookDeliveryLog::count());
        $this->assertSame('success', WebhookDeliveryLog::orderBy('attempt_number')->get()->last()->status);
    }

    public function test_terminal_failure_auto_disables_at_threshold(): void
    {
        $organizer = Organizer::factory()->create();
        $webhook = $this->webhook($organizer, ['order.created'], [
            'retry_policy' => ['max_attempts' => 1, 'max_failures' => 2],
        ]);
        Http::fake(['*' => Http::response('no', 400)]); // non-retryable
        $job = fn ($id) => (new DeliverWebhookJob($webhook->id, $id, 'order.created', ['id' => $id], 1))
            ->handle(app(WebhookHttpClient::class));

        $job('evt-a');
        $this->assertSame('active', $webhook->fresh()->status);
        $this->assertSame(1, $webhook->fresh()->failure_count);
        $job('evt-b');
        $this->assertSame('failed', $webhook->fresh()->status);
        $this->assertSame(2, $webhook->fresh()->failure_count);
    }

    public function test_test_endpoint_uses_safe_client_and_logs(): void
    {
        $organizer = Organizer::factory()->create();
        $webhook = $this->webhook($organizer);
        Http::fake(['*' => Http::response('pong', 200)]);

        $result = $webhook->testEndpoint();

        $this->assertTrue($result['success']);
        $this->assertSame(200, $result['status_code']);
        $this->assertSame('webhook.test', WebhookDeliveryLog::first()->event);
    }

    public function test_order_creation_dispatches_to_subscribed_webhook(): void
    {
        Queue::fake();
        $organizer = Organizer::factory()->create();
        $this->webhook($organizer, ['order.created']);
        $event = \App\Models\Event::factory()->create(['organizer_id' => $organizer->id]);
        Queue::assertNothingPushed(); // event.created not subscribed

        \App\Features\Checkout\Models\Order::factory()->create(['event_id' => $event->id]);

        Queue::assertPushed(DeliverWebhookJob::class, fn ($job) => $job->event === 'order.created');
    }
}

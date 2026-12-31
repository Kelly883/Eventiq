<?php

namespace App\Features\ApiKeys\Jobs;

use App\Features\ApiKeys\Services\WebhookHttpClient;
use App\Models\Webhook;
use App\Models\WebhookDeliveryLog;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;

/**
 * One delivery attempt. Retries are new jobs (attempt+1) dispatched with
 * exponential backoff delay; each attempt writes its own delivery log row.
 * Idempotent per (webhook_id, event_id, attempt_number) via unique index +
 * firstOrCreate, and a succeeded event is never re-delivered.
 */
class DeliverWebhookJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 1;

    public function __construct(
        public string $webhookId,
        public string $eventId,
        public string $event,
        public array $payload,
        public int $attempt = 1,
        // Explicit test-delivery bypass: a test send may deliver to a
        // disabled/inactive webhook WITHOUT mutating its shared status
        // row (concurrent real events must stay blocked, a crash must
        // not leave it active, and restore must not undo auto-disable).
        public bool $isTest = false,
    ) {
        // event_id is a uuid column; a caller-supplied non-UUID id is
        // mapped deterministically so idempotency still holds and
        // Postgres does not 22P02 (SQLite affinity hid this).
        $this->eventId = \App\Support\IdGuard::uuidFor($this->eventId);
        if (isset($this->payload['id'])) {
            $this->payload['id'] = $this->eventId;
        }
        $this->onQueue(config('webhooks.queue', 'webhooks'));
    }

    public function handle(WebhookHttpClient $client): void
    {
        $webhook = \App\Support\IdGuard::isUuid($this->webhookId) ? Webhook::find($this->webhookId) : null;
        if (! $webhook || ($webhook->status !== 'active' && ! $this->isTest)) {
            return;
        }
        if (WebhookDeliveryLog::where('webhook_id', $webhook->id)
            ->where('event_id', $this->eventId)->where('status', 'success')->exists()) {
            return;
        }

        $body = json_encode($this->payload);
        $timestamp = now()->timestamp;
        $signature = 'sha256='.hash_hmac('sha256', $timestamp.'.'.$body, (string) $webhook->secret);

        $result = $client->post($webhook->url, $body, [
            'Content-Type' => 'application/json',
            'X-Eventiq-Event' => $this->event,
            'X-Eventiq-Event-Id' => $this->eventId,
            'X-Eventiq-Timestamp' => (string) $timestamp,
            'X-Eventiq-Signature' => $signature,
            // PRD 277 canonical header name (same HMAC value).
            'X-Webhook-Signature' => $signature,
            'User-Agent' => 'Eventiq-Webhooks/1.0',
        ], (int) ($webhook->timeout_seconds ?? config('webhooks.timeout_seconds', 10)));

        $statusCode = $result['status'];
        $succeeded = $statusCode !== null && $statusCode >= 200 && $statusCode < 300;

        WebhookDeliveryLog::firstOrCreate(
            ['webhook_id' => $webhook->id, 'event_id' => $this->eventId, 'attempt_number' => $this->attempt],
            [
                'event' => $this->event,
                'payload' => $this->payload,
                'status' => $succeeded ? 'success' : ($statusCode === null ? 'error' : 'failed'),
                'response_code' => $statusCode,
                'response_body' => $result['body'],
                'error_message' => $result['error'],
                'duration_ms' => $result['duration_ms'],
                'created_at' => now(),
            ]
        );

        if ($succeeded) {
            // A test send must not reactivate (or otherwise mutate) a
            // disabled webhook: recordSuccess() flips non-disabled
            // statuses back to active.
            if (! $this->isTest) {
                $webhook->recordSuccess();
            }

            return;
        }

        $maxAttempts = (int) ($webhook->retry_policy['max_attempts'] ?? config('webhooks.max_attempts', 5));
        $retryable = $statusCode === null || in_array($statusCode, [408, 429, 500, 502, 503, 504], true);

        if (! $this->isTest && $retryable && $this->attempt < $maxAttempts) {
            $base = (int) ($webhook->retry_policy['backoff_seconds'] ?? config('webhooks.backoff_base_seconds', 60));
            $delay = min($base * (2 ** ($this->attempt - 1)), (int) config('webhooks.backoff_cap_seconds', 3600));
            self::dispatch($this->webhookId, $this->eventId, $this->event, $this->payload, $this->attempt + 1)
                ->delay(now()->addSeconds($delay));

            return;
        }

        // Only terminal failure counts toward auto-disable; a test
        // send never changes status/failure_count either way.
        if (! $this->isTest) {
            $webhook->recordFailure($result['error'] ?? "HTTP {$statusCode}");
        }
    }
}

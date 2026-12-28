<?php

namespace App\Features\ApiKeys\Services;

use App\Features\ApiKeys\Jobs\DeliverWebhookJob;
use App\Models\Webhook;
use App\Models\WebhookDeliveryLog;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;

/**
 * Fan-out entry point: domain observers call dispatch() after commit;
 * every active webhook of the organizer subscribed to the event gets a
 * queued DeliverWebhookJob. Payload envelope:
 *   {id, event, created_at, data: {...minimal resource fields...}}
 * Signed as HMAC-SHA256 over "{timestamp}.{body}" (see DeliverWebhookJob).
 */
class WebhookDispatcher
{
    /** Returns number of deliveries queued. */
    public function dispatch(string $event, ?int $organizerId, array $data, ?string $eventId = null): int
    {
        // Savepoint-wrapped: after-commit callbacks can still run
        // inside an outer transaction (nested commit), where a
        // failed webhooks/delivery-log query would otherwise
        // poison that transaction with 25P02.
        return \App\Support\SafeSavepoint::run(
            'webhook.dispatch',
            fn () => $this->dispatchInner($event, $organizerId, $data, $eventId),
            ['event' => $event, 'organizer_id' => $organizerId],
        ) ?? 0;
    }

    private function dispatchInner(string $event, ?int $organizerId, array $data, ?string $eventId = null): int
    {
        if (! config('webhooks.enabled', true) || $organizerId === null) {
            return 0;
        }
        $eventId = \App\Support\IdGuard::uuidFor($eventId ?? (string) Str::uuid());
        $payload = [
            'id' => $eventId,
            'event' => $event,
            'created_at' => now()->toIso8601String(),
            'data' => $data,
        ];
        if (strlen(json_encode($payload)) > (int) config('webhooks.payload_cap_bytes', 65536)) {
            $payload['data'] = ['truncated' => true];
        }

        $webhooks = Webhook::query()
            ->where('organizer_id', $organizerId)
            ->where('status', 'active')
            ->get()
            ->filter(fn (Webhook $w) => $w->hasSubscribed($event));

        $queued = 0;
        foreach ($webhooks as $webhook) {
            $already = WebhookDeliveryLog::where('webhook_id', $webhook->id)
                ->where('event_id', $eventId)->exists();
            if ($already) {
                continue; // idempotent per event+webhook
            }
            DeliverWebhookJob::dispatch($webhook->id, $eventId, $event, $payload, 1);
            $queued++;
        }

        return $queued;
    }

    /** Dispatch after the surrounding transaction commits. */
    public function dispatchAfterCommit(string $event, ?int $organizerId, array $data, ?string $eventId = null): void
    {
        if (DB::transactionLevel() > 0) {
            DB::afterCommit(fn () => $this->dispatch($event, $organizerId, $data, $eventId));
        } else {
            $this->dispatch($event, $organizerId, $data, $eventId);
        }
    }

    /** Synchronous test delivery through the same safe client + logging. */
    public function test(Webhook $webhook): array
    {
        $eventId = (string) Str::uuid();
        $payload = [
            'id' => $eventId,
            'event' => 'webhook.test',
            'created_at' => now()->toIso8601String(),
            'data' => ['test' => true],
        ];
        // Run the job inline regardless of webhook status being active-only:
        // temporarily treat as active for the test attempt.
        $wasStatus = $webhook->status;
        if ($wasStatus !== 'active') {
            $webhook->forceFill(['status' => 'active'])->saveQuietly();
        }
        try {
            (new DeliverWebhookJob($webhook->id, $eventId, 'webhook.test', $payload, 1))
                ->handle(app(WebhookHttpClient::class));
        } finally {
            if ($wasStatus !== 'active') {
                $webhook->forceFill(['status' => $wasStatus])->saveQuietly();
            }
        }
        $log = WebhookDeliveryLog::where('webhook_id', $webhook->id)
            ->where('event_id', $eventId)->latest('created_at')->first();

        return [
            'success' => $log?->status === 'success',
            'status_code' => $log?->response_code,
            'response_body' => $log?->response_body,
            'error' => $log?->error_message,
            'event_id' => $eventId,
        ];
    }
}

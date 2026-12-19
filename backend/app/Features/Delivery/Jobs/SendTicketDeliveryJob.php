<?php

namespace App\Features\Delivery\Jobs;

use App\Features\Delivery\Models\DeliveryEvent;
use App\Services\TicketDeliveryService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;

/**
 * Sends one ticket delivery and records the truth on its
 * DeliveryEvent row(s): provider success -> sent + delivered_at;
 * provider failure -> pending with next_retry_at while attempts
 * remain (RetryFailedDeliveryJob sweep retries it), failed with
 * error_message once attempts are exhausted. A provider failure is
 * never recorded as success.
 *
 * Payload may carry delivery_event_id (single resend) or
 * delivery_event_ids (one order email covering several tickets).
 */
class SendTicketDeliveryJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public int $tries = 3;
    public int $backoff = 30; // seconds between retries

    /**
     * @param string $channel 'email' | 'sms' | 'dashboard'
     * @param array $data Channel-specific payload, see TicketDeliveryService::send()
     */
    public function __construct(
        public string $channel,
        public array $data,
    ) {
    }

    public function handle(TicketDeliveryService $deliveryService): void
    {
        try {
            $result = $deliveryService->send($this->channel, $this->data);
        } catch (\Throwable $e) {
            $result = ['sent' => false, 'reason' => 'exception', 'error' => $e->getMessage()];
        }

        $sent = ($result['sent'] ?? $result['recorded'] ?? false) === true;
        $this->recordOutcome($sent, $result);

        if (! $sent) {
            Log::warning('SendTicketDeliveryJob: delivery did not succeed', [
                'channel' => $this->channel,
                'result' => $result,
            ]);
        }
    }

    private function recordOutcome(bool $sent, array $result): void
    {
        $ids = array_filter(array_merge(
            isset($this->data['delivery_event_id']) ? [$this->data['delivery_event_id']] : [],
            $this->data['delivery_event_ids'] ?? []
        ));
        if ($ids === []) {
            return;
        }

        foreach (DeliveryEvent::whereIn('id', $ids)->get() as $event) {
            if ($sent) {
                $event->update([
                    'status' => 'sent',
                    'delivered_at' => now(),
                    'last_attempt_at' => now(),
                    'next_retry_at' => null,
                    'error_message' => null,
                    'provider_message_id' => $result['message_id'] ?? $event->provider_message_id,
                ]);
            } elseif ($event->attempt_count >= $event->max_attempts) {
                $event->update([
                    'status' => 'failed',
                    'last_attempt_at' => now(),
                    'next_retry_at' => null,
                    'error_message' => 'Delivery failed: ' . ($result['reason'] ?? 'provider_error'),
                ]);
            } else {
                $event->update([
                    'status' => 'pending',
                    'last_attempt_at' => now(),
                    'next_retry_at' => now()->addMinutes(5),
                    'error_message' => 'Delivery failed: ' . ($result['reason'] ?? 'provider_error'),
                ]);
            }
        }
    }
}

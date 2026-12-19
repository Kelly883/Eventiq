<?php

namespace App\Features\Delivery\Jobs;

use App\Features\Checkout\Models\Ticket;
use App\Features\Delivery\Models\DeliveryEvent;
use App\Features\Delivery\Services\TicketResendService;
use App\Services\TicketDeliveryService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;

/**
 * Delivery retry sweep, scheduled every five minutes in
 * routes/console.php. With no arguments it finds due
 * pending/failed DeliveryEvents (attempts remaining, next_retry_at
 * reached) and re-dispatches SendTicketDeliveryJob for each,
 * claiming the row by pushing next_retry_at forward so overlapping
 * sweeps cannot double-send. Blocked tickets (void / fraud-held /
 * refunded) are re-checked through the resend gates' conditions
 * and skipped. The legacy single-payload form
 * (channel + data) still retries one delivery directly.
 */
class RetryFailedDeliveryJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public function __construct(
        public ?string $channel = null,
        public array $data = [],
        public int $attempts = 1,
    ) {
    }

    public function handle(TicketDeliveryService $deliveryService): void
    {
        if ($this->channel !== null && $this->data !== []) {
            $this->retrySingle($deliveryService);

            return;
        }

        $due = DeliveryEvent::query()
            ->whereIn('status', ['pending', 'failed'])
            ->whereColumn('attempt_count', '<', 'max_attempts')
            ->where(function ($q) {
                $q->whereNull('next_retry_at')->orWhere('next_retry_at', '<=', now());
            })
            ->orderBy('next_retry_at')
            ->limit(100)
            ->get();

        $dispatched = 0;
        foreach ($due as $event) {
            // Claim: only the sweep that moves next_retry_at sends.
            $claimed = DeliveryEvent::whereKey($event->id)
                ->whereIn('status', ['pending', 'failed'])
                ->where(function ($q) {
                    $q->whereNull('next_retry_at')->orWhere('next_retry_at', '<=', now());
                })
                ->update([
                    'status' => 'pending',
                    'attempt_count' => $event->attempt_count + 1,
                    'last_attempt_at' => now(),
                    'next_retry_at' => now()->addMinutes(10),
                ]);
            if ($claimed === 0) {
                continue;
            }

            $ticket = $event->ticket_id ? Ticket::with(['user', 'event', 'ticketTier'])->find($event->ticket_id) : null;
            if ($ticket && ($ticket->fraudHeld()
                || in_array($ticket->status, ['void', 'purged', 'checked_in'], true)
                || in_array($ticket->refund_status, ['refunded', 'fully_refunded', 'charged_back', 'voided'], true))) {
                $event->update([
                    'status' => 'blocked',
                    'next_retry_at' => null,
                    'error_message' => 'Retry skipped: ticket blocked.',
                ]);
                continue;
            }

            $payload = $ticket
                ? app(TicketResendService::class)->jobPayload($ticket, $event->channel, $event->recipient, $event)
                : [
                    'to' => $event->recipient,
                    'subject' => $event->subject ?? 'Your ticket',
                    'body' => $event->body ?? '',
                    'message' => $event->body ?? '',
                    'user_id' => $event->user_id,
                    'ticket_reference' => $event->ticket_reference,
                    'delivery_event_id' => $event->id,
                ];
            // Stored subject/body win over regenerated copy.
            if ($event->channel === 'email') {
                $payload['subject'] = $event->subject ?? $payload['subject'];
                $payload['body'] = $event->body ?? $payload['body'];
                $payload['to'] = $event->recipient;
            }

            SendTicketDeliveryJob::dispatch($event->channel, $payload);
            $dispatched++;
        }

        if ($dispatched > 0) {
            Log::info('RetryFailedDeliveryJob sweep dispatched retries', ['count' => $dispatched]);
        }
    }

    private function retrySingle(TicketDeliveryService $deliveryService): void
    {
        Log::info("Retrying ticket delivery (attempt #{$this->attempts}) via {$this->channel}");

        try {
            $result = $deliveryService->send($this->channel, $this->data);

            if (($result['sent'] ?? $result['recorded'] ?? false) !== true) {
                throw new \RuntimeException("Delivery via {$this->channel} did not succeed: " . json_encode($result));
            }
        } catch (\Throwable $e) {
            if ($this->attempts < 3) {
                Log::info('Scheduling retry #' . ($this->attempts + 1) . ' for delivery failure: ' . $e->getMessage());
                dispatch(new self($this->channel, $this->data, $this->attempts + 1))->delay(now()->addMinutes(5));
            } else {
                Log::error("Exceeded maximum delivery retries for channel {$this->channel}. Error: " . $e->getMessage());
            }
        }
    }
}

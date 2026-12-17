<?php

namespace App\Features\ApiKeys\Observers;

use App\Features\ApiKeys\Services\WebhookDispatcher;
use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use Illuminate\Database\Eloquent\Model;

/**
 * Bridges domain model changes to subscribed developer webhooks.
 * Payloads are minimal ids/status/amounts — no attendee PII, no QR secrets,
 * no gateway credentials.
 */
class WebhookEventObserver
{
    public function __construct(private WebhookDispatcher $dispatcher)
    {
    }

    public function created(Model $model): void
    {
        match (true) {
            $model instanceof Order => $this->send('order.created', $this->eventOrganizer($model->event_id), [
                'order_id' => $model->id, 'event_id' => $model->event_id, 'status' => $this->status($model),
                'total_amount' => (string) $model->total_amount, 'currency' => $model->currency,
            ]),
            $model instanceof Ticket => $this->send('ticket.issued', $this->eventOrganizer($model->event_id), [
                'ticket_id' => $model->id, 'order_id' => $model->order_id, 'event_id' => $model->event_id,
                'ticket_tier_id' => $model->ticket_tier_id, 'status' => $this->status($model),
            ]),
            $model instanceof Event => $this->send('event.created', $model->organizer_id, $this->eventData($model)),
            $model instanceof Payment => $this->payment($model, true),
            default => null,
        };
    }

    public function updated(Model $model): void
    {
        if ($model instanceof Order && $model->wasChanged('status')) {
            $this->send('order.updated', $this->eventOrganizer($model->event_id), [
                'order_id' => $model->id, 'event_id' => $model->event_id, 'status' => $this->status($model),
                'total_amount' => (string) $model->total_amount, 'currency' => $model->currency,
            ]);
        } elseif ($model instanceof Ticket && $model->wasChanged('checked_in') && $model->checked_in) {
            $this->send('ticket.checked_in', $this->eventOrganizer($model->event_id), [
                'ticket_id' => $model->id, 'order_id' => $model->order_id, 'event_id' => $model->event_id,
                'checked_in_at' => optional($model->checked_in_at)->toIso8601String(),
            ]);
        } elseif ($model instanceof Payment && $model->wasChanged('status')) {
            $this->payment($model, false);
        } elseif ($model instanceof RefundRequest && $model->wasChanged('status')
            && $this->status($model) === 'completed') {
            $this->send('refund.processed', $this->eventOrganizer($model->event_id), [
                'refund_id' => $model->id, 'order_id' => $model->order_id, 'ticket_id' => $model->ticket_id,
                'event_id' => $model->event_id, 'refund_amount' => (string) $model->refund_amount,
                'currency' => $model->currency, 'status' => 'completed',
            ]);
        } elseif ($model instanceof Event) {
            $this->send('event.updated', $model->organizer_id, $this->eventData($model));
        }
    }

    private function payment(Payment $model, bool $created): void
    {
        $status = $this->status($model);
        $event = match ($status) {
            'success', 'completed', 'paid' => 'payment.succeeded',
            'failed' => 'payment.failed',
            default => null,
        };
        if ($event === null) {
            return;
        }
        $this->send($event, $model->organizer_id ?? $this->eventOrganizer($model->event_id), [
            'payment_id' => $model->id, 'order_id' => $model->order_id, 'event_id' => $model->event_id,
            'amount' => (string) $model->amount, 'currency' => $model->currency, 'status' => $status,
        ]);
    }

    private function eventData(Event $model): array
    {
        return [
            'event_id' => $model->id, 'organizer_id' => $model->organizer_id,
            'title' => $model->title ?? $model->name ?? null, 'status' => $this->status($model),
            'start_datetime' => optional($model->start_datetime ?? $model->starts_at ?? null)->toIso8601String(),
        ];
    }

    private function eventOrganizer($eventId): ?int
    {
        if ($eventId === null) {
            return null;
        }
        $id = Event::query()->whereKey($eventId)->value('organizer_id');

        return $id === null ? null : (int) $id;
    }

    private function status(Model $model): ?string
    {
        $status = $model->status ?? null;

        return $status instanceof \BackedEnum ? $status->value : ($status === null ? null : (string) $status);
    }

    private function send(string $event, $organizerId, array $data): void
    {
        $this->dispatcher->dispatchAfterCommit($event, $organizerId === null ? null : (int) $organizerId, $data);
    }
}

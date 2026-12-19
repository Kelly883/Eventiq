<?php

namespace App\Features\Payment\Jobs;

use App\Features\Checkout\Models\Order;
use App\Services\TicketDeliveryService;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Log;

class SendPaymentConfirmationJob implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public function __construct(public string|int $orderId)
    {
        $this->onQueue(config('queue.payment_queue', 'default'));
    }

    public function handle(TicketDeliveryService $deliveryService): void
    {
        $order = Order::query()
            ->with(['user:id,email,name', 'event:id,title'])
            ->find($this->orderId);

        if (! $order || ! $order->user?->email) {
            Log::warning('SendPaymentConfirmationJob skipped - order/user email missing', [
                'order_id' => $this->orderId,
            ]);

            return;
        }

        // Inbox row (deduped with the Order completion hook) is
        // created even when the email below is preference-gated.
        $inbox = app(\App\Features\Notifications\Services\InboxNotificationService::class);
        $inbox->notify(
            (string) $order->user_id,
            'order_confirmation',
            'Order confirmed',
            'Your order for ' . ($order->event->title ?? 'your event') . ' is confirmed.',
            ['order_id' => $order->id, 'event_id' => $order->event_id, 'event_title' => $order->event->title ?? null, 'url' => '/my-tickets'],
            dedupeKey: 'order_confirmation:' . $order->id,
            category: 'ticket_updates',
        );

        // Transactional, but respects email_ticket_updates: a user
        // who turned ticket emails off still gets the inbox row.
        if (! $inbox->emailAllowed((string) $order->user_id, 'ticket_updates')) {
            return;
        }

        $deliveryService->send('email', [
            'to' => $order->user->email,
            'subject' => 'Payment confirmed for ' . ($order->event->title ?? 'your event'),
            'body' => 'Your payment has been confirmed and your order is now complete.',
            'template_type' => 'order_confirmation',
            'template_variables' => [
                'user.name' => $order->user->name ?? '',
                'user.email' => $order->user->email,
                'event.title' => $order->event->title ?? '',
                'order.id' => (string) $order->id,
                'order.total' => strtoupper((string) ($order->currency ?: 'NGN')) . ' ' . number_format((float) $order->total_amount, 2),
            ],
        ]);
    }
}

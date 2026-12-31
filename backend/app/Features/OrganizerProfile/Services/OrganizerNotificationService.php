<?php

namespace App\Features\OrganizerProfile\Services;

use App\Features\Checkout\Models\Order;
use App\Mail\TicketSaleNotification;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;

class OrganizerNotificationService
{
    /**
     * Notify the organizer about a successful payment (ticket sale)
     * by queued email, honouring their ticketSales preference.
     *
     * Never logs buyer PII (the previous log-only placeholder logged
     * the customer email); log lines carry ids only.
     */
    public function notifyPaymentSuccess(Order $order): void
    {
        $event = $order->event;
        if (! $event) {
            Log::warning('OrganizerNotificationService: Order has no event', ['order_id' => $order->id]);
            return;
        }

        $organizer = $event->organizer;
        if (! $organizer) {
            Log::warning('OrganizerNotificationService: Event has no organizer', ['event_id' => $event->id]);
            return;
        }

        if (method_exists($organizer, 'wantsTicketSaleNotifications') && ! $organizer->wantsTicketSaleNotifications()) {
            return;
        }

        // Audit #53: profile email is unverified; ticket-sale mail
        // (title/count/total/order id) goes to the account email,
        // or the profile email only when it is the account email.
        $accountEmail = $organizer->user?->email;
        $recipient = ($organizer->email && $accountEmail
            && strcasecmp((string) $organizer->email, (string) $accountEmail) === 0)
            ? $organizer->email : $accountEmail;
        if (! $recipient) {
            Log::warning('OrganizerNotificationService: Organizer has no email for ticket-sale notification', [
                'order_id' => $order->id,
                'organizer_id' => $organizer->id,
            ]);
            return;
        }

        $ticketCount = (int) ($order->relationLoaded('items')
            ? $order->items->sum('quantity')
            : $order->items()->sum('quantity'));
        if ($ticketCount < 1) {
            $ticketCount = (int) $order->tickets()->count();
        }

        try {
            Mail::to($recipient)->queue(new TicketSaleNotification(
                eventTitle: (string) $event->title,
                ticketCount: $ticketCount,
                totalAmount: (string) $order->total_amount,
                currency: strtoupper((string) ($order->currency ?: 'NGN')),
                orderId: (string) $order->id,
            ));
        } catch (\Throwable $e) {
            // Exception messages from mail transports can embed the
            // recipient address; log the class + ids only.
            Log::warning('OrganizerNotificationService: Failed to queue ticket-sale email', [
                'order_id' => $order->id,
                'organizer_id' => $organizer->id,
                'exception' => $e::class,
            ]);
        }
    }
}

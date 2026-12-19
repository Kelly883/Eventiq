<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use App\Mail\Concerns\AppliesDbTemplate;
use Illuminate\Queue\SerializesModels;

/**
 * Organizer notification for a completed ticket sale.
 *
 * Carries only sale facts (event, ticket count, amount) as scalars —
 * deliberately no customer name/email, so neither the queued payload
 * nor the rendered mail exposes buyer PII to the organizer.
 */
class TicketSaleNotification extends Mailable
{
    use Queueable, SerializesModels, AppliesDbTemplate;

    public function __construct(
        public string $eventTitle,
        public int $ticketCount,
        public string $totalAmount,
        public string $currency,
        public string $orderId,
    ) {
    }

    public function build()
    {
        if ($this->applyDbTemplate('ticket_sale', [
            'event.title' => $this->eventTitle,
            'ticket.count' => $this->ticketCount,
            'order.id' => $this->orderId,
            'order.total' => $this->currency . ' ' . number_format((float) $this->totalAmount, 2),
        ])) {
            return $this;
        }

        return $this->subject('New ticket sale — ' . $this->eventTitle)
            ->markdown('emails.organizer.ticket-sale');
    }
}

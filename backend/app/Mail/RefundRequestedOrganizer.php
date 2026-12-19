<?php

namespace App\Mail;

use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use App\Mail\Concerns\AppliesDbTemplate;
use Illuminate\Queue\SerializesModels;

class RefundRequestedOrganizer extends Mailable
{
    use Queueable, SerializesModels, AppliesDbTemplate;

    public function __construct(
        public RefundRequest $refundRequest,
    ) {
    }

    public function build()
    {
        if ($this->applyDbTemplate('refund_requested_organizer', [
            'event.title' => $this->refundRequest->event?->title ?? '',
            'refund.reference' => $this->refundRequest->reference_number,
            'refund.amount' => $this->refundRequest->formatted_refund_amount,
        ])) {
            return $this;
        }

        return $this->subject('New Refund Request - ' . $this->refundRequest->reference_number)
            ->markdown('emails.refunds.requested-organizer', [
                'refundRequest' => $this->refundRequest,
            ]);
    }
}

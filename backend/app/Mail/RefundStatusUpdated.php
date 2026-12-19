<?php

namespace App\Mail;

use App\Features\Refunds\Models\RefundRequest;
use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use App\Mail\Concerns\AppliesDbTemplate;
use Illuminate\Queue\SerializesModels;

class RefundStatusUpdated extends Mailable
{
    use Queueable, SerializesModels, AppliesDbTemplate;

    public function __construct(
        public RefundRequest $refundRequest,
    ) {
    }

    public function build()
    {
        if ($this->applyDbTemplate('refund_status_updated', [
            'refund.reference' => $this->refundRequest->reference_number,
            'refund.amount' => $this->refundRequest->formatted_refund_amount,
            'refund.status' => $this->refundRequest->status_label,
        ])) {
            return $this;
        }

        return $this->subject('Refund Status Updated - ' . $this->refundRequest->reference_number)
            ->markdown('emails.refunds.status-updated', [
                'refundRequest' => $this->refundRequest,
            ]);
    }
}

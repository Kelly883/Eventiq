<?php

namespace App\Mail;

use App\Features\EmailNotifications\Services\HtmlSanitizer;
use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

/**
 * Step 192: "Contact Organizer" form delivery. The sender is an
 * authenticated user; their address goes in Reply-To so the organizer
 * can answer directly, and the organizer's own address is never
 * exposed to the sender (the old mailto button required the organizer
 * to publish their email to be contactable at all).
 */
class OrganizerContactMessage extends Mailable
{
    use Queueable, SerializesModels;

    public function __construct(
        public string $senderName,
        public string $senderEmail,
        public string $messageSubject,
        public string $messageBody,
    ) {
        $this->messageSubject = HtmlSanitizer::headerLine($messageSubject);
    }

    public function build()
    {
        return $this->subject('[Eventiq] '.$this->messageSubject)
            ->replyTo($this->senderEmail, $this->senderName)
            ->text('emails.organizer-contact');
    }
}

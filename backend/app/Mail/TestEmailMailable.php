<?php

namespace App\Mail;

use Illuminate\Bus\Queueable;
use Illuminate\Mail\Mailable;
use Illuminate\Queue\SerializesModels;

class TestEmailMailable extends Mailable
{
    use Queueable, SerializesModels;

    public string $emailSubject;

    public function __construct(
        public string $htmlContent,
        public string $recipientEmail,
        ?string $subject = null,
        public ?string $fromEmail = null,
        public ?string $fromName = null,
    ) {
        $this->emailSubject = \App\Features\EmailNotifications\Services\HtmlSanitizer::headerLine($subject ?? 'Test Email');
    }

    public function build()
    {
        $mail = $this->subject($this->emailSubject)
            ->html(\App\Features\EmailNotifications\Services\HtmlSanitizer::clean($this->htmlContent));
        if ($this->fromEmail) {
            $mail->from($this->fromEmail, $this->fromName ?: null);
        }

        return $mail;
    }
}

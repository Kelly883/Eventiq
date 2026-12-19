<?php

namespace App\Notifications;

use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/**
 * Sent to the PENDING email address when a user requests an email
 * change. Carries the single-use plain token (only its sha256 hash
 * is stored on the user row); the SPA verifies it via
 * POST /api/users/me/email/verify while authenticated.
 */
class EmailChangeVerification extends Notification
{
    public function __construct(public string $token)
    {
    }

    public function via(object $notifiable): array
    {
        return ['mail'];
    }

    public function toMail(object $notifiable): MailMessage
    {
        $frontendUrl = rtrim((string) config('app.frontend_url', config('app.url', 'http://localhost')), '/');
        $url = $frontendUrl . '/verify-email?token=' . urlencode($this->token);

        try {
            $rendered = \App\Features\EmailNotifications\Services\TemplateResolver::renderEmail(
                'email_change_verification',
                ['verify.url' => $url],
                required: ['verify.url'],
            );
        } catch (\Throwable) {
            $rendered = null;
        }
        if ($rendered) {
            $message = (new MailMessage)
                ->subject($rendered['subject'])
                ->view('emails.test', ['html' => $rendered['html']]);
            if (! empty($rendered['from_email'])) {
                $message->from($rendered['from_email'], $rendered['from_name'] ?: null);
            }

            return $message;
        }

        return (new MailMessage)
            ->subject('Verify your new email address')
            ->line('You asked to change the email address on your Eventiq account to this address.')
            ->action('Verify email change', $url)
            ->line('This link expires in 60 minutes and can be used once.')
            ->line('If you did not request this, no further action is required — your current email stays unchanged.');
    }
}

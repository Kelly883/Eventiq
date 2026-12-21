<?php

namespace App\Notifications;

use Illuminate\Notifications\Messages\MailMessage;
use Illuminate\Notifications\Notification;

/**
 * PRD 259: 6-digit code proving ownership of a delivery email
 * address that differs from the account email. Sent via
 * Notification::route('mail', $deliveryEmail) — the code goes to
 * the address being verified, never to the account address.
 */
class DeliveryContactVerificationCode extends Notification
{
    public function __construct(
        public string $code,
        public int $expiresInMinutes = 15,
    ) {
    }

    public function via(object $notifiable): array
    {
        return ['mail'];
    }

    public function toMail(object $notifiable): MailMessage
    {
        return (new MailMessage)
            ->subject('Your Eventiq delivery email verification code')
            ->line('You asked to use this address for ticket delivery on Eventiq.')
            ->line("Your verification code is: {$this->code}")
            ->line("Enter it on the Delivery Settings page within {$this->expiresInMinutes} minutes. It can be used once.")
            ->line('If you did not request this, you can ignore this email — your delivery settings will not change.');
    }
}

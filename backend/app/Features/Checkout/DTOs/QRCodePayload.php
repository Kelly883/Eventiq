<?php

namespace App\Features\Checkout\DTOs;

class QRCodePayload
{
    public function __construct(
        public readonly string $ticketId,
        public readonly string $eventId,
        public readonly string $userId,
        public readonly string $email,
        public readonly string $tier,
        public readonly \DateTimeInterface $expiresAt,
    ) {
    }

    /**
     * Build from a decrypted payload. Accepts snake_case (wire) or
     * camelCase keys; missing/invalid fields throw instead of
     * raising undefined-key warnings or TypeErrors deep in callers.
     */
    public static function fromArray(array $data): self
    {
        $get = fn (string $snake, string $camel) => $data[$snake] ?? $data[$camel] ?? null;
        $fields = [
            'ticket_id' => $get('ticket_id', 'ticketId'),
            'event_id' => $get('event_id', 'eventId'),
            'user_id' => $get('user_id', 'userId'),
            'email' => $data['email'] ?? null,
            'tier' => $data['tier'] ?? null,
            'expires_at' => $get('expires_at', 'expiresAt'),
        ];
        foreach ($fields as $key => $value) {
            if ($value === null || $value === '') {
                throw new \InvalidArgumentException("QR payload missing required field: {$key}");
            }
        }
        $expires = $fields['expires_at'];
        try {
            $expiresAt = $expires instanceof \DateTimeInterface
                ? \DateTimeImmutable::createFromInterface($expires)
                : new \DateTimeImmutable(is_numeric($expires) ? '@' . (int) $expires : (string) $expires);
        } catch (\Throwable $e) {
            throw new \InvalidArgumentException('QR payload expires_at is not a valid date.', 0, $e);
        }

        return new self(
            ticketId: (string) $fields['ticket_id'],
            eventId: (string) $fields['event_id'],
            userId: (string) $fields['user_id'],
            email: (string) $fields['email'],
            tier: (string) $fields['tier'],
            expiresAt: $expiresAt,
        );
    }

    public function toArray(): array
    {
        return [
            'ticket_id' => $this->ticketId,
            'event_id' => $this->eventId,
            'user_id' => $this->userId,
            'email' => $this->email,
            'tier' => $this->tier,
            'expires_at' => $this->expiresAt->format(\DateTimeInterface::ATOM),
        ];
    }
}

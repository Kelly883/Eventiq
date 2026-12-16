<?php

namespace App\Features\Refunds\Enums;

enum RefundStatusEnum: string
{
    case PENDING = 'pending';
    case APPROVED = 'approved';
    case REJECTED = 'rejected';
    case PROCESSING = 'processing';
    case COMPLETED = 'completed';
    case FAILED = 'failed';

    /** Statuses that block a new refund request for the same ticket. */
    public static function activeValues(): array
    {
        return [self::PENDING->value, self::APPROVED->value, self::PROCESSING->value];
    }

    public function isActive(): bool
    {
        return in_array($this->value, self::activeValues(), true);
    }

    public function isTerminal(): bool
    {
        return $this === self::COMPLETED;
    }
}

<?php

namespace App\Features\Payouts\Enums;

enum PayoutStatus: string
{
    case Pending = 'pending';
    case Calculated = 'calculated';
    case Approved = 'approved';
    case Processing = 'processing';
    case Completed = 'completed';
    case Failed = 'failed';
    case Cancelled = 'cancelled';

    public function label(): string
    {
        return ucfirst($this->value);
    }

    public function badgeColor(): string
    {
        return match ($this) {
            self::Completed, self::Approved => 'green',
            self::Pending => 'yellow',
            self::Processing => 'blue',
            self::Failed => 'red',
            self::Calculated, self::Cancelled => 'gray',
        };
    }

    /** @return self[] statuses this status may transition to */
    public function allowedTransitions(): array
    {
        return match ($this) {
            self::Pending => [self::Calculated, self::Approved, self::Cancelled],
            self::Calculated => [self::Approved, self::Cancelled],
            self::Approved => [self::Processing, self::Cancelled],
            self::Processing => [self::Completed, self::Failed],
            self::Failed => [self::Processing, self::Cancelled],
            self::Completed, self::Cancelled => [],
        };
    }

    public function canTransitionTo(self $to): bool
    {
        return in_array($to, $this->allowedTransitions(), true);
    }
}

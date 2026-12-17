<?php

namespace App\Features\Payment\Enums;

enum ConnectStatus: string
{
    case NOT_CONNECTED = 'not_connected';
    case PENDING = 'pending';
    case ENABLED = 'enabled';
    case DISABLED = 'disabled';

    public static function values(): array
    {
        return array_column(self::cases(), 'value');
    }
}

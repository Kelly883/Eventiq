<?php

namespace App\Features\admin\Enums;

/**
 * Canonical user account statuses. Validated on admin writes; not an
 * Eloquent cast (legacy rows may hold other values and must stay readable).
 */
enum UserStatus: string
{
    case Active = 'active';
    case Suspended = 'suspended';
    case Pending = 'pending';
}

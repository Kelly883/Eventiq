<?php

namespace App\Features\admin\Enums;

/**
 * Canonical event moderation statuses. Validated on admin writes; not an
 * Eloquent cast (legacy rows may hold other values and must stay readable).
 */
enum EventStatus: string
{
    case Published = 'published';
    case Draft = 'draft';
    case Cancelled = 'cancelled';
    case Flagged = 'flagged';
}

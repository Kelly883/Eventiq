<?php

namespace App\Features\admin\Enums;

/**
 * Canonical event moderation statuses. Validated on admin writes; not an
 * Eloquent cast (legacy rows may hold other values and must stay readable).
 */
enum EventStatus: string
{
    case Published = 'published';
    // Tier 0 (unverified) organizer's first publish awaiting admin
    // approval. Not publicly visible (public scopes require
    // 'published') and not sellable (cart validation requires
    // 'published'); admin approve publishes it, reject returns draft.
    case PendingReview = 'pending_review';
    case Draft = 'draft';
    case Cancelled = 'cancelled';
    case Flagged = 'flagged';
}

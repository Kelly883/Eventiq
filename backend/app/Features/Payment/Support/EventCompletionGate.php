<?php

namespace App\Features\Payment\Support;

use Illuminate\Support\Facades\DB;

/**
 * Audit #102/#104 residual: payment completion must re-check the
 * event, not just the order. Checkout validates published/not-
 * deleted, but an event can be cancelled (maker-checker race) or
 * soft-deleted (destroy race) while payment is in flight; the
 * webhook/callback/reconcile completion paths then completed the
 * order and issued tickets for a cancelled/deleted event instead
 * of auto-refunding. Every completion path gates on this before
 * completing a not-yet-completed order (already-completed orders
 * still heal missing tickets; cancellation refunds own those).
 */
final class EventCompletionGate
{
    /**
     * True when tickets may still be issued for this event: row
     * exists, not soft-deleted, status published (the same bar
     * checkout applies). A null event id is not gated (no event
     * order); a missing row fails closed.
     */
    public static function eventIsSaleable(mixed $eventId): bool
    {
        if ($eventId === null || $eventId === '') {
            return true;
        }
        $event = DB::table('events')
            ->where('id', $eventId)
            ->first(['status', 'deleted_at']);

        return $event !== null
            && $event->deleted_at === null
            && $event->status === 'published';
    }
}

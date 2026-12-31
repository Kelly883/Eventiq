<?php

namespace App\Features\admin\Support;

/**
 * Thrown when a cancellation that was started as "no paid sales"
 * discovers paid sales under the event lock (audit #102): the
 * caller must route it through maker-checker approval instead of
 * executing refunds under single-admin authority.
 */
class EventCancellationRequiresApprovalException extends \DomainException
{
}

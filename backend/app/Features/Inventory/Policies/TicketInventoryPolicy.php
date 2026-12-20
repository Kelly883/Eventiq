<?php

namespace App\Features\Inventory\Policies;

use App\Features\Inventory\Models\TicketInventory;
use App\Models\Event;
use App\Models\User;
use App\Policies\EventPolicy;

/**
 * Authorization for ticket inventory.
 *
 * Inventory belongs to an event, so every ability delegates to EventPolicy —
 * the same check InventoryController already enforces per endpoint
 * (Gate 'view' for summary/detail/export/audit-log, 'update' for adjust).
 * Registered for TicketInventory in AuthServiceProvider.
 *
 * Previously this was an empty scaffold whose methods returned null
 * (implicit deny for everything, including the owning organizer).
 */
class TicketInventoryPolicy
{
    public function __construct(private EventPolicy $eventPolicy)
    {
    }

    /** Organizers may list inventory (scoped to their own events by queries). */
    public function viewAny(User $user): bool
    {
        return $this->eventPolicy->viewAny($user);
    }

    public function view(User $user, TicketInventory $inventory): bool
    {
        $event = $inventory->event;

        return $event !== null && $this->eventPolicy->view($user, $event);
    }

    /**
     * Creating an inventory row requires owning the event it belongs to.
     * Without an event context, fall back to the organizer check.
     */
    public function create(User $user, ?Event $event = null): bool
    {
        return $event !== null
            ? $this->eventPolicy->update($user, $event)
            : $this->eventPolicy->viewAny($user);
    }

    public function update(User $user, TicketInventory $inventory): bool
    {
        $event = $inventory->event;

        return $event !== null && $this->eventPolicy->update($user, $event);
    }

    /**
     * Inventory rows are derived from ticket tiers/pricing windows and
     * adjustments are an immutable audit trail; there is no delete endpoint
     * and direct deletion would orphan that history.
     */
    public function delete(User $user, TicketInventory $inventory): bool
    {
        return false;
    }

    public function restore(User $user, TicketInventory $inventory): bool
    {
        return false;
    }

    public function forceDelete(User $user, TicketInventory $inventory): bool
    {
        return false;
    }
}

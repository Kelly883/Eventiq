<?php

namespace App\Features\Pricing\Policies;

use App\Models\User;

class PricingWindowPolicy
{
    /**
     * Check if user has an organizer/admin role via role_id, pivot, or legacy column.
     * Mirrors the fallback logic in PricingWindowController::authorizeEventOwner().
     */
    private function isOrganizerOrAdmin(User $user): bool
    {
        if ($user->hasRole('admin') || $user->hasRole('super-admin') || $user->hasRole('organizer')) {
            return true;
        }

        return (string) $user->getAttribute('role') === 'organizer'
            || (bool) $user->organizer?->id;
    }

    /**
     * Admins may manage any event; organizers only their own events.
     */
    private function ownsEvent(User $user, $event): bool
    {
        if ($user->hasRole('admin') || $user->hasRole('super-admin')) {
            return true;
        }

        return $event
            && $event->organizer
            && (string) $event->organizer->user_id === (string) $user->id;
    }

    /**
     * Determine whether the user can view any pricing windows.
     */
    public function viewAny(User $user): bool
    {
        // Organizer surface only; attendee pricing is the public endpoint.
        return $this->isOrganizerOrAdmin($user);
    }

    /**
     * Determine whether the user can view a specific pricing window.
     */
    public function view(User $user, $pricingWindow): bool
    {
        if (! $this->isOrganizerOrAdmin($user)) {
            return false;
        }

        return $this->ownsEvent($user, $pricingWindow->event);
    }

    /**
     * Determine whether the user can create pricing windows.
     * $event is the URL-resolved Event the window will belong to.
     */
    public function create(User $user, $event = null): bool
    {
        if (!$this->isOrganizerOrAdmin($user)) {
            return false;
        }

        return $this->ownsEvent($user, $event);
    }

    /**
     * Determine whether the user can update a pricing window.
     */
    public function update(User $user, $pricingWindow): bool
    {
        if (!$this->isOrganizerOrAdmin($user)) {
            return false;
        }

        return $this->ownsEvent($user, $pricingWindow->event);
    }

    /**
     * Determine whether the user can delete a pricing window.
     */
    public function delete(User $user, $pricingWindow): bool
    {
        if (!$this->isOrganizerOrAdmin($user)) {
            return false;
        }

        return $this->ownsEvent($user, $pricingWindow->event);
    }

    /**
     * Determine whether the user can restore a soft-deleted pricing window.
     */
    public function restore(User $user, $pricingWindow): bool
    {
        if (!$this->isOrganizerOrAdmin($user)) {
            return false;
        }

        return $this->ownsEvent($user, $pricingWindow->event);
    }

    /**
     * Determine whether the user can permanently delete a pricing window.
     */
    public function forceDelete(User $user, $pricingWindow): bool
    {
        return $user->hasRole('super-admin');
    }
}

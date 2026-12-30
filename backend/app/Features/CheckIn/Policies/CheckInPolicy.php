<?php

namespace App\Features\CheckIn\Policies;

use App\Models\Event;
use App\Models\User;

/**
 * Door-staff authorization. Access is a UNION, never either/or:
 * admin = any event, organizer = own events, venue_staff =
 * assigned events. A user who is both organizer and assigned
 * staff keeps both scopes (the previous venue_staff-first branch
 * silently dropped their own events).
 */
class CheckInPolicy
{
    public function isVenueStaff(?User $user): bool
    {
        if ($user === null) {
            return false;
        }
        if ($user->hasRole('admin') || $user->hasRole('organizer') || $user->hasRole('venue_staff')) {
            return true;
        }
        // Legacy rows: an assignment is door access even if the
        // venue_staff role pivot was never backfilled (assignment
        // grants the role going forward). canAccessEvent() still
        // scopes to assigned/own events only. An organizer profile
        // alone is NOT door access — profiles exist for attendees.
        // event_venue_staff is migration-guaranteed
        // (2026_08_10_000000 / 2026_12_18_000006): no Schema
        // introspection probe in the door-access path (Neon
        // pooler 25P02 class).
        return $user->assignedCheckInEvents()->exists();
    }

    public function isAdmin(User $user): bool
    {
        return $user->hasRole('admin');
    }

    public function ownsEvent(User $user, Event $event): bool
    {
        if ($event->user_id !== null && (string) $event->user_id === (string) $user->id) {
            return true;
        }

        return $event->organizer()->where('user_id', $user->id)->exists();
    }

    public function isAssigned(User $user, Event $event): bool
    {
        return $event->venueStaff()->whereKey($user->id)->exists();
    }

    public function canAccessEvent(User $user, Event $event): bool
    {
        return $this->isAdmin($user)
            || $this->isAssigned($user, $event)
            || $this->ownsEvent($user, $event);
    }

    /** 'admin' | 'own' | 'assigned' | null for API payloads. */
    public function accessLevel(User $user, Event $event): ?string
    {
        if ($this->isAdmin($user)) {
            return 'admin';
        }
        if ($this->ownsEvent($user, $event)) {
            return 'own';
        }
        if ($this->isAssigned($user, $event)) {
            return 'assigned';
        }

        return null;
    }

    /**
     * Scope a query whose model has an `event` relation (tickets,
     * check-ins) to events the user may work the door for.
     */
    public function scopeToAccessibleEvents($query, User $user)
    {
        if ($this->isAdmin($user)) {
            return $query;
        }

        return $query->whereHas('event', function ($builder) use ($user) {
            $builder->where(function ($inner) use ($user) {
                $inner->whereHas('organizer', fn ($o) => $o->where('user_id', $user->id))
                    ->orWhere('events.user_id', $user->id)
                    ->orWhereHas('venueStaff', fn ($s) => $s->whereKey($user->id));
            });
        });
    }

    /** Scope an Event query itself to the user's door scope. */
    public function scopeEvents($query, User $user)
    {
        if ($this->isAdmin($user)) {
            return $query;
        }

        return $query->where(function ($inner) use ($user) {
            $inner->whereHas('organizer', fn ($o) => $o->where('user_id', $user->id))
                ->orWhere('events.user_id', $user->id)
                ->orWhereHas('venueStaff', fn ($s) => $s->whereKey($user->id));
        });
    }
}

<?php

use App\Models\Event;
use App\Models\User;
use Illuminate\Support\Facades\Broadcast;

// Private user channel: only the user themselves.
Broadcast::channel('App.Models.User.{id}', fn (User $user, string $id) => (string) $user->id === $id);

// Live check-in stats for one event: admins, the owning organizer, or
// assigned venue (door) staff only.
Broadcast::channel('event.{eventId}.checkin', function (User $user, string $eventId) {
    if (! ctype_digit($eventId)) {
        return false;
    }
    if ($user->isAdmin()) {
        return true;
    }
    $event = Event::find((int) $eventId);
    if (! $event) {
        return false;
    }
    if ($user->organizer && (int) $event->organizer_id === (int) $user->organizer->id) {
        return true;
    }

    return $event->venueStaff()->whereKey($user->id)->exists();
});

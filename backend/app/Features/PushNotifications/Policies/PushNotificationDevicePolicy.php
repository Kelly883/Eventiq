<?php

namespace App\Features\PushNotifications\Policies;

use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Models\User;

/**
 * PRD step 78: device-token ownership.
 * Create/list require an authenticated user (route auth middleware);
 * viewing, updating or deleting a specific device is owner-only, matching
 * the user_id scoping already enforced in the device controllers — a user
 * must never see or mutate another user's device registration.
 * (Admins retain the platform-wide Gate::before bypass.)
 */
class PushNotificationDevicePolicy
{
    public function viewAny(User $user): bool
    {
        return true;
    }

    public function view(User $user, PushNotificationDevice $device): bool
    {
        return (string) $device->user_id === (string) $user->id;
    }

    public function create(User $user): bool
    {
        return true;
    }

    public function update(User $user, PushNotificationDevice $device): bool
    {
        return (string) $device->user_id === (string) $user->id;
    }

    public function delete(User $user, PushNotificationDevice $device): bool
    {
        return (string) $device->user_id === (string) $user->id;
    }
}

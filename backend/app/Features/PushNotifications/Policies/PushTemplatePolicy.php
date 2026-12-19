<?php

namespace App\Features\PushNotifications\Policies;

use App\Features\PushNotifications\Models\PushNotificationTemplate;
use App\Models\User;

/** Admin-only, canonical isAdmin() (see EmailTemplatePolicy). */
class PushTemplatePolicy
{
    public function viewAny(User $user): bool
    {
        return $user->isAdmin();
    }

    public function view(User $user, PushNotificationTemplate $template): bool
    {
        return $user->isAdmin();
    }

    public function create(User $user): bool
    {
        return $user->isAdmin();
    }

    public function update(User $user, PushNotificationTemplate $template): bool
    {
        return $user->isAdmin();
    }

    public function delete(User $user, PushNotificationTemplate $template): bool
    {
        return $user->isAdmin() && ! $template->is_system_template;
    }

    public function sendTest(User $user, ?PushNotificationTemplate $template = null): bool
    {
        return $user->isAdmin();
    }
}

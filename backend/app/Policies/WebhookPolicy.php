<?php

namespace App\Policies;

use App\Models\User;
use App\Models\Webhook;

class WebhookPolicy
{
    public function view(User $user, Webhook $webhook): bool
    {
        return $user->organizer !== null && (int) $webhook->organizer_id === (int) $user->organizer->id;
    }

    public function delete(User $user, Webhook $webhook): bool
    {
        return $user->organizer !== null && (int) $webhook->organizer_id === (int) $user->organizer->id;
    }
}

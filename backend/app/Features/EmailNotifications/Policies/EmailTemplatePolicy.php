<?php

namespace App\Features\EmailNotifications\Policies;

use App\Features\EmailNotifications\Models\EmailTemplate;
use App\Models\User;

/**
 * Platform-wide email templates are admin-only (any editor can inject
 * content into the platform mail channel). isAdmin() is the canonical
 * check: it covers the legacy role column, the admin role, and every
 * superadmin spelling — hasRole('admin')/hasRole('super-admin') missed
 * superadmin/super_admin accounts the route middleware admits.
 */
class EmailTemplatePolicy
{
    public function viewAny(User $user): bool
    {
        return $user->isAdmin();
    }

    public function view(User $user, EmailTemplate $emailTemplate): bool
    {
        return $user->isAdmin();
    }

    public function create(User $user): bool
    {
        return $user->isAdmin();
    }

    public function update(User $user, EmailTemplate $emailTemplate): bool
    {
        return $user->isAdmin();
    }

    public function delete(User $user, EmailTemplate $emailTemplate): bool
    {
        return $user->isAdmin() && ! $emailTemplate->is_system_template;
    }

    public function sendTest(User $user, ?EmailTemplate $emailTemplate = null): bool
    {
        return $user->isAdmin();
    }
}

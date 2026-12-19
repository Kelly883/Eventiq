<?php

namespace App\Features\admin\Support;

use App\Models\User;

/**
 * Last-admin / last-superadmin lockout protection.
 *
 * Counts ACTIVE privileged accounts (a suspended admin cannot sign
 * in, so they do not count toward keeping the platform operable).
 * Every demotion, suspension, or role removal that would strip
 * privilege from a target must pass through here.
 */
class AdminGuard
{
    public static function activeAdminCount(?string $excludingUserId = null): int
    {
        return User::query()->admins()
            ->where('status', 'active')
            ->when($excludingUserId, fn ($q) => $q->whereKeyNot($excludingUserId))
            ->count();
    }

    public static function activeSuperAdminCount(?string $excludingUserId = null): int
    {
        return User::query()->superAdmins()
            ->where('status', 'active')
            ->when($excludingUserId, fn ($q) => $q->whereKeyNot($excludingUserId))
            ->count();
    }

    /**
     * Error message when stripping $target's privilege (demote /
     * suspend / delete-role) would lock the platform out, else null.
     */
    public static function lockoutError(User $target): ?string
    {
        if ($target->isSuperAdmin() && self::activeSuperAdminCount($target->id) < 1) {
            return 'Cannot remove the last active superadmin.';
        }
        if ($target->isAdmin() && self::activeAdminCount($target->id) < 1) {
            return 'Cannot remove the last active admin.';
        }

        return null;
    }
}

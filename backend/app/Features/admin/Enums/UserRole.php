<?php

namespace App\Features\admin\Enums;

/**
 * Canonical platform roles assignable through the admin API.
 *
 * NOTE: deliberately NOT used as an Eloquent cast on User::$role. The
 * roles table can contain additional roles (e.g. moderator) and legacy
 * rows may hold values outside this set; a cast would make those rows
 * unreadable. Admin write endpoints validate against this enum instead.
 */
enum UserRole: string
{
    case Admin = 'admin';
    case Organizer = 'organizer';
    case Attendee = 'attendee';
}

<?php

namespace App\Features\PushNotifications\Exceptions;

use RuntimeException;

/**
 * A live device token is registered to a different user. Registration
 * must not silently reassign it (token knowledge != ownership); the
 * the previous owner must unregister/logout first; a self-asserted
 * transfer flag never reassigns it (audit 2026-12-30 #14).
 */
class DeviceTokenConflictException extends RuntimeException
{
}

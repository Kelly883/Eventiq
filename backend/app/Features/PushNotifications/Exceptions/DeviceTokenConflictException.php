<?php

namespace App\Features\PushNotifications\Exceptions;

use RuntimeException;

/**
 * A live device token is registered to a different user. Registration
 * must not silently reassign it (token knowledge != ownership); the
 * caller must explicitly transfer (transfer=true, authenticated) or
 * the previous owner must unregister/logout first.
 */
class DeviceTokenConflictException extends RuntimeException
{
}

<?php

namespace App\Support;

use Illuminate\Support\Str;

/**
 * Identifier shape guards for Postgres strict typing.
 *
 * SQLite type affinity silently accepts a UUID string compared
 * against a BIGINT column (and vice versa); Postgres raises 22P02,
 * turning a bogus id in a URL/body into a 500 instead of a 404/422.
 * Check the shape before the value reaches a typed column.
 */
class IdGuard
{
    /** Positive BIGINT id (events, ticket_tiers, organizers, ...). */
    public static function isBigintId(mixed $value): bool
    {
        if (is_int($value)) {
            return $value > 0;
        }

        return is_string($value)
            && preg_match('/^[1-9][0-9]{0,18}$/', $value) === 1;
    }

    public static function isUuid(mixed $value): bool
    {
        return is_string($value) && Str::isUuid($value);
    }

    /**
     * Deterministic UUID for a caller-supplied non-UUID identifier
     * (e.g. a webhook event id like "evt-1") so it can be stored in a
     * uuid column while preserving idempotency: the same input always
     * maps to the same UUID. UUID inputs pass through unchanged.
     */
    public static function uuidFor(string $value): string
    {
        if (Str::isUuid($value)) {
            return Str::lower($value);
        }

        $hash = hash('sha256', $value);

        // Shape as a version-5-style UUID (variant bits set).
        return sprintf(
            '%s-%s-5%s-%s%s-%s',
            substr($hash, 0, 8),
            substr($hash, 8, 4),
            substr($hash, 13, 3),
            dechex(8 | (hexdec($hash[16]) & 3)),
            substr($hash, 17, 3),
            substr($hash, 20, 12)
        );
    }
}

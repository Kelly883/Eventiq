<?php

namespace App\Support;

/**
 * Single tier-image URL policy shared by every request that accepts
 * ticket tiers (store event, update event, update tiers), so the
 * host allowlist cannot be bypassed by choosing a different endpoint.
 *
 * Allowed: raster image data URLs, or http(s) URLs on our own storage
 * hosts (config ticketing.tier_image_allowed_hosts, else app/S3/AWS
 * hosts + localhost for dev). Everything else — external hosts,
 * userinfo, blob:, svg/html data URLs, non-http schemes — is rejected.
 */
class TierImageUrl
{
    /** Validation error message, or null when the value is acceptable. */
    public static function error(mixed $value): ?string
    {
        if ($value === null || $value === '') {
            return null;
        }
        if (! is_string($value)) {
            return 'Tier image URL must be a valid URL.';
        }
        if (str_starts_with($value, 'data:')) {
            // Only raster image data URLs; text/html and svg+xml data
            // URLs are stored-XSS carriers.
            return preg_match('#^data:image/(png|jpe?g|webp|gif);base64,#i', $value)
                ? null
                : 'Tier image URL must be a valid URL.';
        }
        if (str_starts_with($value, 'blob:')) {
            // blob: URLs are session-local and dangle once stored.
            return 'Tier image URL must be a valid URL.';
        }
        $parts = parse_url($value);
        if ($parts === false || empty($parts['host'])
            || ! in_array(strtolower($parts['scheme'] ?? ''), ['http', 'https'], true)
            || filter_var($value, FILTER_VALIDATE_URL) === false) {
            return 'Tier image URL must be a valid URL.';
        }
        if (isset($parts['user']) || isset($parts['pass'])) {
            return 'Tier image URL must not contain userinfo.';
        }
        $host = strtolower($parts['host']);
        if (! in_array($host, self::allowedHosts(), true)) {
            return 'Tier image URL must be from our storage.';
        }

        return null;
    }

    /** @return array<int,string> */
    private static function allowedHosts(): array
    {
        $configured = array_filter(array_map(
            fn ($h) => strtolower(trim($h)),
            explode(',', (string) config('ticketing.tier_image_allowed_hosts', ''))
        ));
        if ($configured !== []) {
            return array_values($configured);
        }

        return array_values(array_filter(array_map(
            fn ($h) => $h ? strtolower($h) : null,
            [
                parse_url((string) config('app.url'), PHP_URL_HOST),
                parse_url((string) (config('filesystems.disks.s3.url') ?? ''), PHP_URL_HOST),
                parse_url((string) (config('filesystems.disks.s3.endpoint') ?? ''), PHP_URL_HOST),
                parse_url((string) env('AWS_URL', ''), PHP_URL_HOST),
                'localhost',
                '127.0.0.1',
            ]
        )));
    }
}

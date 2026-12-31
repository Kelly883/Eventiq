<?php

namespace App\Support;

/**
 * Single tier-image URL policy shared by every request that accepts
 * ticket tiers (store event, update event, update tiers), so the
 * host allowlist cannot be bypassed by choosing a different endpoint.
 *
 * Allowed: raster image data URLs, or https URLs on our own storage
 * hosts (config ticketing.tier_image_allowed_hosts, else app/S3/AWS
 * hosts). localhost/127.0.0.1 + plain http are local/testing only
 * (#73); non-local hosts must be https on port 443. Everything else
 * — external hosts, userinfo, blob:, svg/html data URLs — rejected.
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
        $isLocalHost = in_array($host, ['localhost', '127.0.0.1', '::1'], true);
        if ($isLocalHost && ! self::isLocalEnv()) {
            return 'Tier image URL must be from our storage.';
        }
        if (! $isLocalHost) {
            if (strtolower($parts['scheme'] ?? '') !== 'https') {
                return 'Tier image URL must use https.';
            }
            if (isset($parts['port']) && (int) $parts['port'] !== 443) {
                return 'Tier image URL must be from our storage.';
            }
        }

        return null;
    }

    /**
     * Read-path revalidation (partial #73): a stored URL that
     * fails today's policy — e.g. a legacy http://127.0.0.1 or
     * plain-http value written before the policy — is served as
     * null, never rendered to visitors. The stored row itself is
     * cleaned by ticketing:scrub-legacy-tier-images.
     */
    public static function sanitize(mixed $value): ?string
    {
        if (! is_string($value) || $value === '') {
            return null;
        }

        return self::error($value) === null ? $value : null;
    }

    private static function isLocalEnv(): bool
    {
        return in_array((string) config('app.env', 'production'), ['local', 'testing'], true);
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
                // #73: localhost fallback only outside production.
                self::isLocalEnv() ? 'localhost' : null,
                self::isLocalEnv() ? '127.0.0.1' : null,
            ]
        )));
    }
}

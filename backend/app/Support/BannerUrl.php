<?php

namespace App\Support;

use Illuminate\Support\Facades\Storage;

/**
 * Normalizes a stored events.banner_image_url for display.
 *
 * Legacy uploads (events 15-18, 2026-12-28) persisted URLs on the
 * app's own host under /storage/... — Render's ephemeral public
 * disk. The files vanished on the next deploy, so those URLs 404
 * forever while the homepage kept rendering them as broken/grey
 * card images. Current uploads never mint such URLs (durable
 * S3/R2 or DB-served /api/events/{id}/banner), so an app-host
 * /storage banner URL whose file no longer exists on the public
 * disk is dead by construction: report null and let clients show
 * their branded placeholder instead of a broken image. If the
 * file does exist (local dev, same-container upload), keep it.
 */
final class BannerUrl
{
    public static function publicUrl(?string $url): ?string
    {
        if ($url === null || trim($url) === '') {
            return null;
        }

        $path = parse_url($url, PHP_URL_PATH);
        if (!is_string($path)) {
            return $url;
        }
        $path = '/' . ltrim($path, '/');
        if (!str_starts_with($path, '/storage/')) {
            return $url;
        }

        $host = parse_url($url, PHP_URL_HOST);
        $appHost = parse_url((string) config('app.url'), PHP_URL_HOST);
        if ($host && $appHost && strcasecmp((string) $host, (string) $appHost) !== 0) {
            // /storage on some other host is not our ephemeral disk.
            return $url;
        }

        $relative = substr($path, strlen('/storage/'));
        try {
            if ($relative !== '' && Storage::disk('public')->exists($relative)) {
                return $url;
            }
        } catch (\Throwable $e) {
            // Disk unreadable: treat as dead rather than serving a
            // URL that will 404 in the browser.
        }

        return null;
    }
}

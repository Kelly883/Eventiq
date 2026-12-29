<?php

namespace App\Support;

use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Facades\Storage;

/**
 * Single decision point for S3-compatible object storage (R2/S3).
 *
 * Production containers (api/worker/scheduler) have ephemeral,
 * unshared filesystems: anything written to local/public disk is
 * lost on redeploy and invisible to sibling services. Object
 * storage only counts as configured when key+secret+bucket are all
 * present AND the public URL does not point back at the app host
 * (AWS_URL=https://<app>/storage mints dead URLs — banners hit
 * exactly this on 2026-12-28 and fell back to DB storage).
 */
final class ObjectStorage
{
    public static function configured(): bool
    {
        return !empty(config('filesystems.disks.s3.key'))
            && !empty(config('filesystems.disks.s3.secret'))
            && !empty(config('filesystems.disks.s3.bucket'));
    }

    /** Public URL would resolve to durable object storage, not the app. */
    public static function publicUrlIsDurable(): bool
    {
        if (!self::configured()) {
            return false;
        }
        $urlHost = parse_url((string) (config('filesystems.disks.s3.url') ?? ''), PHP_URL_HOST);
        if (!$urlHost) {
            // No AWS_URL: url() falls back to the endpoint/bucket host,
            // which is durable object storage.
            return true;
        }
        $appHost = parse_url((string) config('app.url'), PHP_URL_HOST);

        return !$appHost || strcasecmp((string) $urlHost, (string) $appHost) !== 0;
    }

    /** Disk for publicly served uploads (avatars, logos). */
    public static function publicDisk(): Filesystem
    {
        return self::publicUrlIsDurable()
            ? Storage::disk('s3')
            : Storage::disk('public');
    }

    /**
     * Disk for private generated files (compliance reports): written
     * by the worker, read by the API, so it must be shared. S3 when
     * configured (URL durability is irrelevant — downloads stream
     * through the API), local only as the dev/single-container path.
     */
    public static function privateDisk(): Filesystem
    {
        return self::configured()
            ? Storage::disk('s3')
            : Storage::disk('local');
    }
}

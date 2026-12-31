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

    /** Private bucket fully configured AND distinct from public. */
    public static function privateConfigured(): bool
    {
        $bucket = (string) (config('filesystems.disks.s3_private.bucket') ?? '');
        if ($bucket === ''
            || empty(config('filesystems.disks.s3_private.key'))
            || empty(config('filesystems.disks.s3_private.secret'))) {
            return false;
        }
        // Same bucket (same endpoint) as the public disk is not
        // private at all, whatever the env var is called.
        $sameEndpoint = (string) (config('filesystems.disks.s3_private.endpoint') ?? '')
            === (string) (config('filesystems.disks.s3.endpoint') ?? '');

        return ! ($sameEndpoint && $bucket === (string) (config('filesystems.disks.s3.bucket') ?? ''));
    }

    /**
     * Disk for private generated files (compliance reports): written
     * by the worker, read by the API, so it must be shared.
     *
     * Fail closed (audit 2026-12-30 #3): when public object storage
     * is configured, reports go ONLY to the separate private bucket
     * (AWS_PRIVATE_BUCKET, no public access). Falling back to the
     * public bucket — or to ephemeral local disk the API cannot see
     * — would silently expose or lose them, so an unconfigured
     * private bucket is a loud configuration error instead. Local
     * disk remains the dev/single-container path when no object
     * storage is configured at all.
     */
    public static function privateDisk(): Filesystem
    {
        if (self::privateConfigured()) {
            return Storage::disk('s3_private');
        }
        if (self::configured()) {
            throw new \RuntimeException(
                'Private object storage is not configured: set AWS_PRIVATE_BUCKET to a separate bucket with no public access (it must differ from AWS_BUCKET).'
            );
        }

        return Storage::disk('local');
    }
}

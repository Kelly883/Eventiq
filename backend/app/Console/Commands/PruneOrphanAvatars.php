<?php

namespace App\Console\Commands;

use App\Models\Organizer;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\Storage;

class PruneOrphanAvatars extends Command
{
    protected $signature = 'organizer:prune-orphan-avatars {--dry-run : List orphans without deleting} {--days=7 : Only prune files older than this many days}';
    protected $description = 'Delete orphaned avatar files in avatars/* not referenced by any organizer.avatarUrl or users.avatar_url (S3 + public).';

    public function handle(): int
    {
        $dryRun = (bool) $this->option('dry-run');
        $days = (int) $this->option('days');
        if ($days < 1) {
            $this->error('--days must be at least 1.');

            return self::FAILURE;
        }
        $cutoff = now()->subDays($days);

        // Collect all referenced paths from DB. Attendee avatars
        // live in users.avatar_url under the same avatars/ prefix;
        // omitting them deleted in-use profile photos (audit
        // 2026-12-30 #4). Include soft-deleted organizers too:
        // their avatar may be restored with the profile.
        $urls = Organizer::withTrashed()->whereNotNull('avatarUrl')->pluck('avatarUrl')
            ->merge(User::whereNotNull('avatar_url')->pluck('avatar_url'));
        // Audit #95: referenced paths are normalized (URL-decoded,
        // host/query stripped, segment-boundary avatars/ match) so
        // an encoded or CDN-hosted avatarUrl still protects its
        // file. The same normalization applies to disk listings.
        $referenced = collect($urls)
            ->map(fn ($url) => self::normalizeAvatarPath(is_string($url) ? $url : null))
            ->filter()->unique()->flip(); // flip for O(1) lookup

        $disks = ['public'];
        try {
            $s3Configured = !empty(config('filesystems.disks.s3.key')) && !empty(config('filesystems.disks.s3.bucket'));
            if ($s3Configured) $disks[] = 's3';
        } catch (\Throwable $e) {}

        $totalOrphans = 0;
        $totalDeleted = 0;
        foreach ($disks as $diskName) {
            try {
                $disk = Storage::disk($diskName);
                $files = $disk->allFiles('avatars');
            } catch (\Throwable $e) {
                $this->warn("Disk {$diskName} not available: {$e->getMessage()}");
                continue;
            }
            foreach ($files as $file) {
                $normalizedFile = self::normalizeAvatarPath($file);
                if ($normalizedFile === null || isset($referenced[$normalizedFile])) continue;
                // Age check, fail closed: an unreadable mtime must
                // never make a file deletable.
                try {
                    $lastModified = $disk->lastModified($file);
                    if (! $lastModified
                        || \Carbon\Carbon::createFromTimestamp($lastModified)->greaterThan($cutoff)) {
                        continue;
                    }
                } catch (\Throwable $e) {
                    $this->warn("Skipping {$diskName}:{$file} — age unknown: {$e->getMessage()}");
                    continue;
                }
                $totalOrphans++;
                if ($dryRun) {
                    $this->line("[dry-run] {$diskName}:{$file}");
                } else {
                    try {
                        if (! $disk->delete($file)) {
                            $this->error("Failed {$diskName}:{$file} — delete returned false");
                            continue;
                        }
                        $totalDeleted++;
                        $this->info("Deleted {$diskName}:{$file}");
                    } catch (\Throwable $e) {
                        $this->error("Failed {$diskName}:{$file} — {$e->getMessage()}");
                    }
                }
            }
        }

        if ($dryRun) {
            $this->info("Found {$totalOrphans} orphan(s) older than {$days}d (dry-run, not deleted).");
        } else {
            $this->info("Pruned {$totalDeleted}/{$totalOrphans} orphan avatar(s) older than {$days}d.");
        }
        return self::SUCCESS;
    }

    /**
     * Canonical `avatars/...` path for a stored avatarUrl or a disk
     * listing entry, or null when it is not an avatar path. Decodes
     * percent-encoding (bounded, for double-encoded values), strips
     * scheme/host/query/fragment and any prefix before the avatars/
     * segment, and collapses duplicate slashes — so the referenced
     * set and the file list compare in the same space (audit #95).
     */
    public static function normalizeAvatarPath(?string $value): ?string
    {
        if ($value === null || trim($value) === '') {
            return null;
        }
        $path = trim(str_replace('\\', '/', $value));
        if (preg_match('#^[a-z][a-z0-9+.-]*://#i', $path) || str_starts_with($path, '//')) {
            $path = parse_url($path, PHP_URL_PATH) ?: '';
        } else {
            $path = preg_split('/[?#]/', $path, 2)[0];
        }
        for ($i = 0; $i < 2 && str_contains($path, '%'); $i++) {
            $decoded = rawurldecode($path);
            if ($decoded === $path) {
                break;
            }
            $path = $decoded;
        }
        $path = preg_replace('#/+#', '/', ltrim($path, '/'));
        if (str_starts_with($path, 'storage/')) {
            $path = substr($path, strlen('storage/'));
        }
        if (! str_starts_with($path, 'avatars/')) {
            $pos = strpos($path, '/avatars/');
            if ($pos === false) {
                return null;
            }
            $path = substr($path, $pos + 1);
        }
        // A traversal segment can never be a real avatar key; treat
        // it as unmatchable rather than letting it alias a file.
        if (in_array('..', explode('/', $path), true)) {
            return null;
        }

        return $path;
    }
}

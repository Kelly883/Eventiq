<?php

namespace App\Jobs;

use App\Models\Organizer;
use Illuminate\Bus\Queueable;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Bus\Dispatchable;
use Illuminate\Queue\InteractsWithQueue;
use Illuminate\Queue\SerializesModels;
use Illuminate\Support\Facades\Storage;

class ProcessAvatarUpload implements ShouldQueue
{
    use Dispatchable, InteractsWithQueue, Queueable, SerializesModels;

    public $tries = 3;
    public $backoff = [5, 15, 30];

    public function __construct(
        public string $organizerId,
        public string $path,
        public string $content,
        public string $mime,
        public ?string $oldAvatarUrl,
        public int $expectedVersion
    ) {}

    public function handle(): void
    {
        $organizer = Organizer::find($this->organizerId);
        if (!$organizer) return;

        // Optimistic lock: only update if version matches expected (no concurrent win)
        if ((int) $organizer->avatarVersion !== $this->expectedVersion) {
            // Another upload won — delete this orphan file
            try {
                $disk = $this->disk();
                $disk->delete($this->path);
            } catch (\Throwable $e) {}
            return;
        }

        // Only ever write inside an avatars/<id>/<file> prefix.
        if (!preg_match('#^avatars/[A-Za-z0-9-]+/[A-Za-z0-9._-]+$#', $this->path)
            || str_contains($this->path, '..')) {
            return;
        }

        // Resize/re-encode, fail-closed (same rule as the
        // controller): undecodable/polyglot bytes are never stored
        // and the profile is left pointing at the previous avatar.
        $resized = $this->resizeImageTo400($this->content, $this->mime);
        if ($resized === null || $resized === '') {
            return;
        }

        $disk = $this->disk();
        $disk->put($this->path, $resized, 'public');
        $url = $disk->url($this->path);

        // Atomic update with version increment
        $updated = Organizer::where('id', $organizer->id)
            ->where('avatarVersion', $this->expectedVersion)
            ->update(['avatarUrl' => $url, 'avatarVersion' => $this->expectedVersion + 1]);

        if ($updated) {
            // Delete old
            if ($this->oldAvatarUrl) {
                $oldPath = $this->extractStoragePath($this->oldAvatarUrl);
                if ($oldPath && $oldPath !== $this->path) {
                    try { $disk->delete($oldPath); } catch (\Throwable $e) {}
                    try { Storage::disk('s3')->delete($oldPath); } catch (\Throwable $e) {}
                }
            }
            try { \Illuminate\Support\Facades\Cache::forget("organizer:public:{$organizer->id}:v*"); } catch (\Throwable $e) {}
        } else {
            // Lost race — delete orphan
            try { $disk->delete($this->path); } catch (\Throwable $e) {}
        }
    }

    private function disk()
    {
        try {
            $s3Configured = !empty(config('filesystems.disks.s3.key')) && !empty(config('filesystems.disks.s3.bucket'));
            return $s3Configured ? Storage::disk('s3') : Storage::disk('public');
        } catch (\Throwable $e) {
            return Storage::disk('public');
        }
    }

    /** Re-encode to 400x400 of the same format, or null (fail-closed). */
    private function resizeImageTo400(string $content, string $mime): ?string
    {
        if (!extension_loaded('gd')) return null;
        if ($mime === 'image/webp' && !function_exists('imagewebp')) return null;
        if (!in_array($mime, ['image/jpeg', 'image/png', 'image/webp'], true)) return null;
        $src = @imagecreatefromstring($content);
        if (!$src) return null;
        try {
            $w = imagesx($src); $h = imagesy($src);
            if ($w < 1 || $h < 1) return null;
            $dst = imagecreatetruecolor(400, 400);
            if (!$dst) return null;
            try {
                if (in_array($mime, ['image/png','image/webp'], true)) {
                    imagealphablending($dst, false);
                    imagesavealpha($dst, true);
                    $t = imagecolorallocatealpha($dst, 0,0,0,127);
                    if ($t !== false) imagefill($dst,0,0,$t);
                }
                $size = min($w,$h);
                $sx = (int)(($w - $size)/2); $sy = (int)(($h - $size)/2);
                if (!imagecopyresampled($dst,$src,0,0,$sx,$sy,400,400,$size,$size)) return null;
                ob_start();
                $encoded = match ($mime) {
                    'image/png' => imagepng($dst),
                    'image/webp' => imagewebp($dst),
                    default => imagejpeg($dst,null,90),
                };
                $out = ob_get_clean();
                if (!$encoded || $out === false || $out === '') return null;
                $check = @getimagesizefromstring($out);
                $expected = match ($mime) {
                    'image/png' => IMAGETYPE_PNG,
                    'image/webp' => IMAGETYPE_WEBP,
                    default => IMAGETYPE_JPEG,
                };
                return ($check && $check[2] === $expected) ? $out : null;
            } finally {
                imagedestroy($dst);
            }
        } catch (\Throwable $e) {
            return null;
        } finally {
            imagedestroy($src);
        }
    }

    private function extractStoragePath(?string $url): ?string
    {
        if (!$url) return null;
        $path = str_starts_with($url, 'avatars/') ? $url : parse_url($url, PHP_URL_PATH);
        if (!$path) return null;
        $path = ltrim($path,'/');
        if (str_starts_with($path,'storage/')) $path = substr($path,8);
        $pos = strpos($path,'avatars/');
        $path = $pos!==false ? substr($path,$pos) : null;
        // avatarUrl is user-settable: never delete outside a plain
        // avatars/<id>/<file> object (no traversal to other prefixes).
        if ($path === null
            || !preg_match('#^avatars/[A-Za-z0-9-]+/[A-Za-z0-9._-]+$#', urldecode($path))
            || str_contains($path, '..')) {
            return null;
        }
        return $path;
    }
}

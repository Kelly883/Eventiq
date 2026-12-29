<?php

namespace App\Support;

/**
 * Re-encode an uploaded image so stored bytes carry no EXIF/GPS,
 * XMP/ICC metadata or appended payload (polyglot tail).
 *
 * Static JPEG/PNG/GIF/WebP are decoded and re-encoded with GD in
 * the same format. Animated GIF/WebP cannot go through GD without
 * flattening to the first frame, so their containers are rebuilt
 * instead: only frame/loop chunks survive, metadata/comment
 * extensions are dropped and anything appended after the logical
 * end of the file is truncated.
 *
 * Fail-closed: returns null on any decode/parse/encode failure;
 * callers must reject the upload rather than store original bytes.
 */
class ImageReencoder
{
    private const TYPES = [
        'image/jpeg' => IMAGETYPE_JPEG,
        'image/jpg' => IMAGETYPE_JPEG,
        'image/png' => IMAGETYPE_PNG,
        'image/gif' => IMAGETYPE_GIF,
        'image/webp' => IMAGETYPE_WEBP,
    ];

    public static function reencode(string $bytes, string $mime, ?string $sourcePath = null): ?string
    {
        $mime = strtolower(trim($mime));
        if ($bytes === '' || ! isset(self::TYPES[$mime])) {
            return null;
        }
        $info = @getimagesizefromstring($bytes);
        if (! $info || $info[2] !== self::TYPES[$mime]) {
            return null;
        }

        if ($mime === 'image/gif') {
            $stripped = self::stripGif($bytes);
            if ($stripped === null) {
                return null;
            }
            // Animated: container rebuild preserves every frame.
            if (self::gifFrameCount($bytes) > 1) {
                return $stripped;
            }
            // Static GIF falls through to GD re-encode below.
        }
        if ($mime === 'image/webp' && self::webpChunk($bytes, 'ANIM') !== null) {
            return self::stripWebp($bytes);
        }

        return self::gdReencode($bytes, $mime, $sourcePath);
    }

    private static function gdReencode(string $bytes, string $mime, ?string $sourcePath): ?string
    {
        if (! extension_loaded('gd')) {
            return null;
        }
        $encoder = match ($mime) {
            'image/png' => 'imagepng',
            'image/gif' => 'imagegif',
            'image/webp' => 'imagewebp',
            default => 'imagejpeg',
        };
        if (! function_exists($encoder)) {
            return null;
        }
        $src = @imagecreatefromstring($bytes);
        if (! $src) {
            return null;
        }
        try {
            if (($mime === 'image/jpeg' || $mime === 'image/jpg') && $sourcePath !== null) {
                $src = self::applyExifOrientation($src, $sourcePath);
                if (! $src) {
                    return null;
                }
            }
            if (in_array($mime, ['image/png', 'image/webp', 'image/gif'], true)) {
                imagealphablending($src, false);
                imagesavealpha($src, true);
            }
            ob_start();
            $encoded = match ($mime) {
                'image/png' => imagepng($src),
                'image/gif' => imagegif($src),
                'image/webp' => imagewebp($src, null, 90),
                default => imagejpeg($src, null, 90),
            };
            $out = ob_get_clean();
            if (! $encoded || $out === false || $out === '') {
                return null;
            }
            $check = @getimagesizefromstring($out);

            return ($check && $check[2] === self::TYPES[$mime]) ? $out : null;
        } catch (\Throwable) {
            return null;
        } finally {
            if ($src) {
                imagedestroy($src);
            }
        }
    }

    /** Bake EXIF orientation into pixels before EXIF is stripped. */
    private static function applyExifOrientation(\GdImage $image, string $path): ?\GdImage
    {
        if (! function_exists('exif_read_data')) {
            return $image;
        }
        $exif = @exif_read_data($path);
        $orientation = is_array($exif) ? (int) ($exif['Orientation'] ?? 1) : 1;
        $result = match ($orientation) {
            2 => (imageflip($image, IMG_FLIP_HORIZONTAL) ? $image : null),
            3 => imagerotate($image, 180, 0) ?: null,
            4 => (imageflip($image, IMG_FLIP_VERTICAL) ? $image : null),
            5 => self::rotateFlip($image, -90, IMG_FLIP_HORIZONTAL),
            6 => imagerotate($image, -90, 0) ?: null,
            7 => self::rotateFlip($image, 90, IMG_FLIP_HORIZONTAL),
            8 => imagerotate($image, 90, 0) ?: null,
            default => $image,
        };
        if ($result !== null && $result !== $image) {
            imagedestroy($image);
        }

        return $result;
    }

    private static function rotateFlip(\GdImage $image, int $angle, int $mode): ?\GdImage
    {
        $rotated = imagerotate($image, $angle, 0);
        if (! $rotated) {
            return null;
        }
        if (! imageflip($rotated, $mode)) {
            imagedestroy($rotated);

            return null;
        }

        return $rotated;
    }

    // ── GIF container rebuild ─────────────────────────────────────

    private static function gifFrameCount(string $bytes): int
    {
        $count = 0;
        self::walkGif($bytes, function (string $kind) use (&$count) {
            if ($kind === 'image') {
                $count++;
            }
        });

        return $count;
    }

    /**
     * Rebuild a GIF keeping header, graphic-control, image and
     * loop (NETSCAPE2.0/ANIMEXTS1.0) blocks only. Comment,
     * plain-text and other application extensions (metadata /
     * payload carriers) are dropped; bytes after the 0x3B trailer
     * are truncated. Null on any structural surprise.
     */
    private static function stripGif(string $bytes): ?string
    {
        $out = null;
        $ok = self::walkGif($bytes, function (string $kind, string $chunk) use (&$out) {
            $out = ($out ?? '').$chunk;
        });

        return $ok && $out !== null && str_ends_with($out, "\x3B") ? $out : null;
    }

    /** @param callable(string,string):void $emit kept chunks only */
    private static function walkGif(string $bytes, callable $emit): bool
    {
        $len = strlen($bytes);
        if ($len < 14 || ! in_array(substr($bytes, 0, 6), ['GIF87a', 'GIF89a'], true)) {
            return false;
        }
        // Logical screen descriptor + optional global colour table.
        $packed = ord($bytes[10]);
        $pos = 13;
        if ($packed & 0x80) {
            $pos += 3 * (2 ** (($packed & 0x07) + 1));
        }
        if ($pos > $len) {
            return false;
        }
        $emit('header', substr($bytes, 0, $pos));

        $subBlocks = function (int $p) use ($bytes, $len): ?int {
            while (true) {
                if ($p >= $len) {
                    return null;
                }
                $size = ord($bytes[$p]);
                $p++;
                if ($size === 0) {
                    return $p;
                }
                $p += $size;
                if ($p > $len) {
                    return null;
                }
            }
        };

        while ($pos < $len) {
            $marker = ord($bytes[$pos]);
            if ($marker === 0x3B) { // trailer: logical EOF
                $emit('trailer', "\x3B");

                return true;
            }
            if ($marker === 0x2C) { // image descriptor + data
                if ($pos + 10 > $len) {
                    return false;
                }
                $imagePacked = ord($bytes[$pos + 9]);
                $end = $pos + 10;
                if ($imagePacked & 0x80) {
                    $end += 3 * (2 ** (($imagePacked & 0x07) + 1));
                }
                if ($end >= $len) {
                    return false;
                }
                $end++; // LZW minimum code size
                $end = $subBlocks($end);
                if ($end === null) {
                    return false;
                }
                $emit('image', substr($bytes, $pos, $end - $pos));
                $pos = $end;
                continue;
            }
            if ($marker === 0x21) { // extension
                if ($pos + 2 > $len) {
                    return false;
                }
                $label = ord($bytes[$pos + 1]);
                $end = $subBlocks($pos + 2);
                if ($end === null) {
                    return false;
                }
                $chunk = substr($bytes, $pos, $end - $pos);
                $keep = $label === 0xF9 // graphic control (delay/disposal)
                    || ($label === 0xFF // application: loop counts only
                        && (str_contains($chunk, 'NETSCAPE2.0')
                            || str_contains($chunk, 'ANIMEXTS1.0')));
                if ($keep) {
                    $emit('extension', $chunk);
                }
                $pos = $end;
                continue;
            }

            return false;
        }

        return false; // no trailer
    }

    // ── WebP container rebuild (animated) ─────────────────────────

    private static function webpChunk(string $bytes, string $fourcc): ?string
    {
        foreach (self::webpChunks($bytes) ?? [] as [$id, $chunk]) {
            if ($id === $fourcc) {
                return $chunk;
            }
        }

        return null;
    }

    /** @return array<int,array{0:string,1:string}>|null [fourcc, raw chunk incl. header/pad] */
    private static function webpChunks(string $bytes): ?array
    {
        $len = strlen($bytes);
        if ($len < 20 || substr($bytes, 0, 4) !== 'RIFF' || substr($bytes, 8, 4) !== 'WEBP') {
            return null;
        }
        $riffSize = unpack('V', substr($bytes, 4, 4))[1];
        $end = min($len, 8 + $riffSize);
        $chunks = [];
        $pos = 12;
        while ($pos + 8 <= $end) {
            $id = substr($bytes, $pos, 4);
            $size = unpack('V', substr($bytes, $pos + 4, 4))[1];
            $chunkLen = 8 + $size + ($size % 2);
            if ($pos + $chunkLen > $end) {
                return null;
            }
            $chunks[] = [$id, substr($bytes, $pos, $chunkLen)];
            $pos += $chunkLen;
        }

        return $pos === $end ? $chunks : null;
    }

    /**
     * Rebuild an animated WebP keeping only VP8X/ANIM/ANMF/ALPH/
     * VP8 /VP8L chunks (EXIF/XMP /ICCP dropped, VP8X metadata
     * flags cleared); appended bytes after the RIFF payload are
     * truncated. Null on any structural surprise.
     */
    private static function stripWebp(string $bytes): ?string
    {
        $chunks = self::webpChunks($bytes);
        if ($chunks === null) {
            return null;
        }
        $keep = ['VP8X', 'ANIM', 'ANMF', 'ALPH', 'VP8 ', 'VP8L'];
        $body = 'WEBP';
        $sawAnim = false;
        $sawFrame = false;
        foreach ($chunks as [$id, $chunk]) {
            if (! in_array($id, $keep, true)) {
                continue;
            }
            if ($id === 'VP8X' && strlen($chunk) >= 9) {
                // Clear ICC (0x20), EXIF (0x08) and XMP (0x04) flags.
                $chunk[8] = chr(ord($chunk[8]) & ~0x2C);
            }
            $sawAnim = $sawAnim || $id === 'ANIM';
            $sawFrame = $sawFrame || $id === 'ANMF';
            $body .= $chunk;
        }
        if (! $sawAnim || ! $sawFrame) {
            return null;
        }

        return 'RIFF'.pack('V', strlen($body)).$body;
    }
}

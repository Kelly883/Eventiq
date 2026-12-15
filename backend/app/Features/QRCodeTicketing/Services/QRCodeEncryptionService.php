<?php

namespace App\Features\QRCodeTicketing\Services;

use Illuminate\Support\Facades\Log;

class QRCodeEncryptionService
{
    private const V2_PREFIX = 'v2:';

    private static function getKey(): string
    {
        $key = env('QR_ENCRYPTION_KEY');
        if (!$key) {
            throw new \RuntimeException('QR_ENCRYPTION_KEY not configured. Set it in .env to a dedicated 32-byte base64-encoded value.');
        }
        $decoded = base64_decode($key, true);
        if ($decoded === false || strlen($decoded) !== 32) {
            throw new \RuntimeException('QR_ENCRYPTION_KEY must base64-decode to exactly 32 bytes.');
        }
        return $decoded;
    }

    private static function encryptionKey(): string
    {
        return hash_hmac('sha256', 'qr-encryption-v2', self::getKey(), true);
    }

    public static function encrypt(array $payload): string
    {
        $key = self::encryptionKey();
        $iv = random_bytes(12);
        $tag = '';
        $encrypted = openssl_encrypt(
            json_encode($payload),
            'aes-256-gcm',
            $key,
            OPENSSL_RAW_DATA,
            $iv,
            $tag
        );
        if ($encrypted === false) {
            throw new \RuntimeException('QR payload encryption failed.');
        }
        return self::V2_PREFIX . base64_encode($iv . $tag . $encrypted);
    }

    public static function decrypt(string $encryptedPayload): ?array
    {
        try {
            if (str_starts_with($encryptedPayload, self::V2_PREFIX)) {
                $data = base64_decode(substr($encryptedPayload, strlen(self::V2_PREFIX)), true);
                if ($data === false || strlen($data) < 28) {
                    return null;
                }
                $iv = substr($data, 0, 12);
                $tag = substr($data, 12, 16);
                $encrypted = substr($data, 28);
                $decrypted = openssl_decrypt(
                    $encrypted,
                    'aes-256-gcm',
                    self::encryptionKey(),
                    OPENSSL_RAW_DATA,
                    $iv,
                    $tag
                );
                if ($decrypted === false) {
                    return null;
                }
                $decoded = json_decode($decrypted, true);
                return is_array($decoded) ? $decoded : null;
            }

            $key = self::getKey();
            $data = base64_decode($encryptedPayload, true);
            if ($data === false || strlen($data) <= 16) {
                return null;
            }
            $iv = substr($data, 0, 16);
            $encrypted = substr($data, 16);
            $decrypted = openssl_decrypt(
                $encrypted,
                'AES-256-CBC',
                $key,
                OPENSSL_RAW_DATA,
                $iv
            );
            if ($decrypted === false) {
                return null;
            }
            $decoded = json_decode($decrypted, true);
            return is_array($decoded) ? $decoded : null;
        } catch (\Throwable $e) {
            Log::warning('QR decryption failed: ' . $e->getMessage());
            return null;
        }
    }

    public static function sign(array $payload): string
    {
        $key = self::getKey();
        return hash_hmac('sha256', json_encode($payload), $key);
    }

    public static function verifySignature(array $payload, string $signature): bool
    {
        $expected = self::sign($payload);
        return hash_equals($expected, $signature);
    }
}

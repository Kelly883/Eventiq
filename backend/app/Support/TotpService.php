<?php
namespace App\Support;

/** RFC 6238 TOTP (SHA-1, 30s, 6 digits) — no external dependency. */
class TotpService
{
    public static function generateSecret(): string
    {
        return self::base32Encode(random_bytes(20));
    }

    public static function otpauthUri(string $secret, string $account, string $issuer = 'EventIQ'): string
    {
        return 'otpauth://totp/' . rawurlencode($issuer . ':' . $account)
            . '?secret=' . $secret . '&issuer=' . rawurlencode($issuer) . '&digits=6&period=30';
    }

    public static function verify(string $secret, string $code, int $window = 1, ?int $timestamp = null): bool
    {
        $code = preg_replace('/\D/', '', $code);
        if (strlen($code) !== 6) return false;
        $counter = intdiv($timestamp ?? time(), 30);
        for ($i = -$window; $i <= $window; $i++) {
            if (hash_equals(self::codeForCounter($secret, $counter + $i), $code)) return true;
        }
        return false;
    }

    public static function codeForCounter(string $secret, int $counter): string
    {
        $key = self::base32Decode($secret);
        $hash = hash_hmac('sha1', pack('J', $counter), $key, true);
        $offset = ord($hash[19]) & 0x0f;
        $value = ((ord($hash[$offset]) & 0x7f) << 24) | (ord($hash[$offset + 1]) << 16)
            | (ord($hash[$offset + 2]) << 8) | ord($hash[$offset + 3]);
        return str_pad((string) ($value % 1000000), 6, '0', STR_PAD_LEFT);
    }

    /** @return string[] plaintext recovery codes (store only hashes) */
    public static function generateRecoveryCodes(int $count = 8): array
    {
        $codes = [];
        for ($i = 0; $i < $count; $i++) {
            $codes[] = strtoupper(bin2hex(random_bytes(4)) . '-' . bin2hex(random_bytes(4)));
        }
        return $codes;
    }

    public static function hashRecoveryCode(string $code): string
    {
        return hash('sha256', strtoupper(trim($code)));
    }

    private static function base32Encode(string $data): string
    {
        $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        $bits = 0; $value = 0; $out = '';
        foreach (str_split($data) as $char) {
            $value = ($value << 8) | ord($char); $bits += 8;
            while ($bits >= 5) { $out .= $alphabet[($value >> ($bits - 5)) & 31]; $bits -= 5; }
        }
        if ($bits > 0) $out .= $alphabet[($value << (5 - $bits)) & 31];
        return $out;
    }

    private static function base32Decode(string $data): string
    {
        $alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
        $data = strtoupper(preg_replace('/[^A-Za-z2-7]/', '', $data));
        $bits = 0; $value = 0; $out = '';
        foreach (str_split($data) as $char) {
            $value = ($value << 5) | strpos($alphabet, $char); $bits += 5;
            if ($bits >= 8) { $out .= chr(($value >> ($bits - 8)) & 0xff); $bits -= 8; }
        }
        return $out;
    }
}

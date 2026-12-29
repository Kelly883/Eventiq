<?php

namespace App\Support;

/**
 * RFC 4226/6238 TOTP (SHA-1, 30s step, 6 digits) — the profile every
 * authenticator app speaks. Implemented directly: no 2FA package is
 * in composer.json and adding one for ~80 lines is not warranted.
 */
class Totp
{
    private const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

    public static function generateSecret(int $bytes = 20): string
    {
        return self::base32Encode(random_bytes($bytes));
    }

    public static function code(string $secret, ?int $timestamp = null): ?string
    {
        $key = self::base32Decode($secret);
        if ($key === null || $key === '') {
            return null;
        }
        $counter = intdiv($timestamp ?? time(), 30);
        $binary = pack('J', $counter);
        $hash = hash_hmac('sha1', $binary, $key, true);
        $offset = ord($hash[19]) & 0x0F;
        $value = ((ord($hash[$offset]) & 0x7F) << 24)
            | (ord($hash[$offset + 1]) << 16)
            | (ord($hash[$offset + 2]) << 8)
            | ord($hash[$offset + 3]);

        return str_pad((string) ($value % 1_000_000), 6, '0', STR_PAD_LEFT);
    }

    /** Accept the neighbouring steps too (clock skew), constant-time. */
    public static function verify(string $secret, string $code, int $window = 1): bool
    {
        return self::verifyCounter($secret, $code, $window) !== null;
    }

    /**
     * Like verify(), but returns the matched time-step counter so
     * callers can enforce single use: a counter at or below the last
     * accepted one is a replay and must be rejected even inside its
     * validity window (pentest 2026-12-29).
     */
    public static function verifyCounter(string $secret, string $code, int $window = 1): ?int
    {
        $code = preg_replace('/\s+/', '', trim($code));
        if (! preg_match('/^\d{6}$/', $code)) {
            return null;
        }
        $now = time();
        for ($i = -$window; $i <= $window; $i++) {
            $expected = self::code($secret, $now + $i * 30);
            if ($expected !== null && hash_equals($expected, $code)) {
                return intdiv($now + $i * 30, 30);
            }
        }

        return null;
    }

    public static function otpauthUri(string $secret, string $account, string $issuer): string
    {
        return 'otpauth://totp/'.rawurlencode($issuer.':'.$account)
            .'?secret='.rawurlencode($secret)
            .'&issuer='.rawurlencode($issuer)
            .'&algorithm=SHA1&digits=6&period=30';
    }

    public static function base32Encode(string $data): string
    {
        $bits = '';
        foreach (str_split($data) as $char) {
            $bits .= str_pad(decbin(ord($char)), 8, '0', STR_PAD_LEFT);
        }
        $out = '';
        foreach (str_split($bits, 5) as $chunk) {
            $out .= self::ALPHABET[bindec(str_pad($chunk, 5, '0', STR_PAD_RIGHT))];
        }

        return $out;
    }

    public static function base32Decode(string $secret): ?string
    {
        $secret = strtoupper(preg_replace('/[\s=-]+/', '', trim($secret)));
        if ($secret === '' || preg_match('/[^A-Z2-7]/', $secret)) {
            return null;
        }
        $bits = '';
        foreach (str_split($secret) as $char) {
            $bits .= str_pad(decbin(strpos(self::ALPHABET, $char)), 5, '0', STR_PAD_LEFT);
        }
        $out = '';
        foreach (str_split($bits, 8) as $chunk) {
            if (strlen($chunk) === 8) {
                $out .= chr(bindec($chunk));
            }
        }

        return $out;
    }
}

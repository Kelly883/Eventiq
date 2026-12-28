<?php

namespace App\Support;

/**
 * Single source of truth for audit-log redaction.
 *
 * Used at WRITE time (model creating hook, so stored JSON payloads never
 * contain secrets — redaction is irreversible by design) and again at
 * READ time (resources / maskSensitiveData / export) so legacy rows
 * written before this existed are still safe to display.
 *
 * Rules:
 *  - Sensitive keys (password/token/secret/api_key/authorization/cookie/
 *    session/two_factor/otp/cvv/card/ssn/credential/nonce/...) are
 *    replaced with '[REDACTED]' recursively, case/underscore/camelCase
 *    insensitive.
 *  - IP values (ip / ip_address / forwarded-for style keys, and IPs
 *    embedded in free-text strings) are masked to first octet/group.
 *    The audit_logs.ip_address COLUMN itself is stored raw (it is the
 *    audit evidence) and masked by every API surface via maskIp().
 *  - Emails embedded in string values are partially masked.
 *  - JSON payload fields are capped per-field (default 64KB) AFTER
 *    sanitizing, with an explicit truncated marker + original size.
 *    No raw preview is ever kept.
 */
final class AuditSanitizer
{
    public const REDACTED = '[REDACTED]';

    /** Per-field JSON cap in bytes (post-sanitize). */
    public const MAX_JSON_BYTES = 65536;

    /** Key segments that mark a value as secret. */
    private const SENSITIVE_SEGMENTS = [
        'password', 'passwd', 'pwd', 'secret', 'token', 'authorization',
        'cookie', 'session', 'otp', 'cvv', 'cvc', 'ssn', 'credential',
        'credentials', 'nonce', 'signature', 'auth', 'sql', 'sqlstate', 'query',
        'host', 'database', 'connection', 'dsn', 'trace', 'stacktrace',
    ];

    /** Joined-key substrings that mark a value as secret. */
    private const SENSITIVE_SUBSTRINGS = [
        'twofactor', 'apikey', 'privatekey', 'cardnumber', 'clientsecret',
        'refreshtoken', 'accesstoken', 'bearertoken', 'sessionid',
        'recoverycode', 'securitycode',
    ];

    /** Keys whose string value is an IP or forwarded-for list. */
    private const IP_KEYS = ['ip', 'ipaddress', 'forwardedfor', 'xforwardedfor', 'remoteaddr', 'clientip'];

    public static function isSensitiveKey(string $key): bool
    {
        $segments = self::keySegments($key);
        foreach ($segments as $segment) {
            if (in_array($segment, self::SENSITIVE_SEGMENTS, true)) {
                return true;
            }
        }
        $joined = implode('', $segments);
        foreach (self::SENSITIVE_SUBSTRINGS as $needle) {
            if (str_contains($joined, $needle)) {
                return true;
            }
        }

        return false;
    }

    /** @return string[] lowercase alphanumeric segments of a key */
    private static function keySegments(string $key): array
    {
        $spaced = preg_replace('/(?<=[a-z0-9])(?=[A-Z])/', ' ', $key) ?? $key;
        $parts = preg_split('/[^a-zA-Z0-9]+/', strtolower($spaced)) ?: [];

        return array_values(array_filter($parts, fn ($p) => $p !== ''));
    }

    private static function isIpKey(string $key): bool
    {
        return in_array(implode('', self::keySegments($key)), self::IP_KEYS, true);
    }

    /**
     * Recursively sanitize any value. $key is the array key the value
     * sits under (null at the top level).
     */
    public static function sanitizeValue(mixed $value, ?string $key = null): mixed
    {
        if ($key !== null && self::isSensitiveKey($key)) {
            return self::REDACTED;
        }

        if (is_array($value)) {
            $out = [];
            foreach ($value as $k => $v) {
                $out[$k] = self::sanitizeValue($v, is_string($k) ? $k : null);
            }

            return $out;
        }

        if (is_string($value)) {
            if ($key !== null && self::isIpKey($key)) {
                return self::maskIp($value);
            }

            return self::sanitizeString($value);
        }

        return $value;
    }

    /** Mask emails and IPs embedded in free text. */
    public static function sanitizeString(string $value): string
    {
        // Raw SQL / DB connection metadata must never reach admin UI or
        // exports (legacy rows stored exception text verbatim).
        $value = preg_replace('/SQLSTATE\[[^\]]+\][^\n]*/i', '[database error redacted]', $value) ?? $value;
        $value = preg_replace('/\b(insert into|update|delete from|select)\s+["`]?[a-z_][a-z0-9_]*["`]?\b[^\n]*/i', '[query redacted]', $value) ?? $value;
        $value = preg_replace('/\b(Host|Database|Port|Connection):\s*[^,\s)]+/i', '$1: [redacted]', $value) ?? $value;
        $value = preg_replace('/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?:neon\.tech|amazonaws\.com|render\.com)\b/i', '[host redacted]', $value) ?? $value;
        $value = preg_replace_callback(
            '/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/',
            fn (array $m) => self::maskEmail($m[0]),
            $value
        ) ?? $value;

        // IPv4
        $value = preg_replace_callback(
            '/\b(\d{1,3})\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/',
            fn (array $m) => $m[1].'.xxx.xxx.xxx',
            $value
        ) ?? $value;

        // IPv6 (full or compressed forms containing at least two colons)
        $value = preg_replace_callback(
            '/\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}\b|\b[0-9a-fA-F]{1,4}::[0-9a-fA-F]{1,4}\b/',
            fn (array $m) => self::maskIp($m[0]) ?? self::REDACTED,
            $value
        ) ?? $value;

        return $value;
    }

    public static function maskEmail(string $email): string
    {
        $at = strrpos($email, '@');
        if ($at === false || $at === 0) {
            return self::REDACTED;
        }

        return $email[0].'***@'.substr($email, $at + 1);
    }

    /**
     * Mask an IP or forwarded-for list ("203.0.113.1, 10.0.0.1").
     * IPv4 -> first octet kept; IPv6 -> first group kept. Anything
     * unparseable is fully redacted rather than passed through.
     */
    public static function maskIp(?string $ip): ?string
    {
        if ($ip === null || trim($ip) === '') {
            return $ip === null ? null : $ip;
        }

        if (str_contains($ip, ',')) {
            return implode(', ', array_map(
                fn (string $part) => self::maskIp(trim($part)) ?? self::REDACTED,
                explode(',', $ip)
            ));
        }

        $ip = trim($ip);

        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
            return explode('.', $ip)[0].'.xxx.xxx.xxx';
        }

        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
            $first = explode(':', $ip)[0];

            return ($first === '' ? 'xxxx' : $first).':xxxx:xxxx:xxxx:xxxx:xxxx:xxxx:xxxx';
        }

        return self::REDACTED;
    }

    /**
     * Sanitize + cap a JSON payload field. Returns the value to store /
     * display. Oversized payloads become a marker array with the
     * original byte size and top-level key NAMES only (never values).
     */
    public static function sanitizeJsonField(mixed $value, int $maxBytes = self::MAX_JSON_BYTES): mixed
    {
        if ($value === null) {
            return null;
        }

        $sanitized = self::sanitizeValue($value);

        if (is_string($sanitized)) {
            return strlen($sanitized) > $maxBytes
                ? substr($sanitized, 0, $maxBytes).'…[truncated]'
                : $sanitized;
        }

        if (! is_array($sanitized)) {
            return $sanitized;
        }

        $json = json_encode($sanitized, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        if ($json !== false && strlen($json) <= $maxBytes) {
            return $sanitized;
        }

        return [
            'truncated' => true,
            'original_size_bytes' => $json !== false ? strlen($json) : 0,
            'preview_keys' => array_slice(array_map('strval', array_keys($sanitized)), 0, 20),
        ];
    }

    /**
     * Sanitize a full audit record array (maskSensitiveData).
     * Raw request/response bodies are removed entirely (PRD step
     * 104) — even sanitized, they are the highest-risk payload and
     * the detail resource is the only sanctioned read path for
     * them. Other payload fields are sanitized + capped,
     * ip_address masked, free-text fields string-sanitized.
     */
    public static function sanitizeRecord(array $data): array
    {
        foreach (['request_data', 'response_data'] as $field) {
            if (array_key_exists($field, $data)) {
                $data[$field] = null;
            }
        }
        foreach (['geolocation', 'changed_fields', 'metadata'] as $field) {
            if (array_key_exists($field, $data)) {
                $data[$field] = self::sanitizeJsonField($data[$field]);
            }
        }

        if (! empty($data['ip_address']) && is_string($data['ip_address'])) {
            $data['ip_address'] = self::maskIp($data['ip_address']);
        }

        foreach (['description', 'error_message', 'user_agent'] as $field) {
            if (! empty($data[$field]) && is_string($data[$field])) {
                $data[$field] = self::sanitizeString($data[$field]);
            }
        }

        return $data;
    }

    /** Would sanitizing change this value? (scrub-command detection) */
    public static function needsScrub(mixed $value): bool
    {
        if ($value === null) {
            return false;
        }

        $before = json_encode($value, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $after = json_encode(self::sanitizeJsonField($value), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

        return $before !== $after;
    }
}

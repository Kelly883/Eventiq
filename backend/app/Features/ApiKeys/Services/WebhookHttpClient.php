<?php

namespace App\Features\ApiKeys\Services;

use App\Support\DnsResolver;
use Closure;
use Illuminate\Support\Facades\Http;

/**
 * SSRF-safe outbound client for webhook delivery.
 *
 * Rules: https only (http only when webhooks.allow_http, i.e. local/testing),
 * host must resolve (A + AAAA) exclusively to public addresses — private,
 * reserved, loopback, link-local (incl. cloud metadata 169.254.169.254) and
 * unspecified addresses are rejected. Redirects are followed manually
 * (max webhooks.max_redirects) with every hop re-validated, so a public URL
 * cannot bounce us into an internal one. When cURL is available the
 * validated IP is pinned via CURLOPT_RESOLVE so DNS cannot be rebound
 * between validation and connect (TLS SNI/hostname verification unchanged).
 */
class WebhookHttpClient
{
    /** @var null|Closure(string): array<int,string> Injectable resolver override (tests). */
    private ?Closure $resolver;

    private ?DnsResolver $dnsResolver;

    public function __construct(?Closure $resolver = null, ?DnsResolver $dnsResolver = null)
    {
        $this->resolver = $resolver;
        $this->dnsResolver = $dnsResolver;
    }

    /** @return array{ok: bool, error: ?string, ips: array<int,string>} */
    public function validateUrl(string $url, bool $resolveDns = true): array
    {
        $parts = parse_url($url);
        if ($parts === false || empty($parts['host']) || empty($parts['scheme'])) {
            return $this->fail('Malformed URL.');
        }

        $scheme = strtolower($parts['scheme']);
        if ($scheme !== 'https' && ! ($scheme === 'http' && config('webhooks.allow_http'))) {
            return $this->fail('Webhook URL must use https and must not point to a private or internal address.');
        }
        $port = $parts['port'] ?? ($scheme === 'https' ? 443 : 80);
        if (! in_array($port, $scheme === 'https' ? [443] : [80, 443], true)) {
            return $this->fail('Webhook URL port is not allowed.');
        }
        if (isset($parts['user']) || isset($parts['pass'])) {
            return $this->fail('Webhook URL must not contain credentials.');
        }

        $host = trim($parts['host'], '[]');
        $lowerHost = strtolower($host);
        if ($lowerHost === 'localhost' || str_ends_with($lowerHost, '.local') || str_ends_with($lowerHost, '.internal')) {
            return $this->fail('Webhook URL must not point to a private or internal address.');
        }
        if (! $resolveDns && ! filter_var($host, FILTER_VALIDATE_IP)) {
            // Syntax-level check (model validation): no DNS, but reject
            // obviously-internal hostnames. Full resolution happens in the
            // form request and again at dispatch time.
            $lower = strtolower($host);
            if ($lower === 'localhost' || str_ends_with($lower, '.local') || str_ends_with($lower, '.internal')) {
                return $this->fail('Webhook URL must not point to a private or internal address.');
            }
            return ['ok' => true, 'error' => null, 'ips' => []];
        }
        $ips = filter_var($host, FILTER_VALIDATE_IP) ? [$host] : $this->resolve($host);
        if ($ips === []) {
            return $this->fail('Webhook host does not resolve.');
        }
        foreach ($ips as $ip) {
            if (! $this->isPublicIp($ip)) {
                return $this->fail('Webhook URL must not point to a private or internal address.');
            }
        }

        return ['ok' => true, 'error' => null, 'ips' => $ips];
    }

    public function isPublicIp(string $ip): bool
    {
        // FILTER_FLAG_NO_PRIV_RANGE|NO_RES_RANGE covers RFC1918, loopback,
        // link-local (169.254/16, fe80::/10), CGNAT-adjacent reserved space,
        // documentation ranges and ::1. Explicitly reject 0.0.0.0/8 + :: too.
        if ($ip === '0.0.0.0' || $ip === '::' || str_starts_with($ip, '0.')) {
            return false;
        }
        $flags = FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE;
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
            // 100.64.0.0/10 CGNAT is not flagged private by PHP.
            $long = ip2long($ip);
            if ($long >= ip2long('100.64.0.0') && $long <= ip2long('100.127.255.255')) {
                return false;
            }

            return filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4 | $flags) !== false;
        }
        if (filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
            $packed = inet_pton($ip);
            if ($packed === false || strlen($packed) !== 16) {
                return false;
            }
            $b = array_values(unpack('C16', $packed));
            $embedded = fn (int $offset) => implode('.', array_slice($b, $offset, 4));
            $zero = fn (int $from, int $to) => array_slice($b, $from, $to - $from + 1) === array_fill(0, $to - $from + 1, 0);

            // Audit 2026-12-30 #26: judge embedded IPv4 at the BYTE
            // level. The old dotted-only regex missed hex forms
            // (::ffff:7f00:1), expanded forms, IPv4-translated
            // (::ffff:0:7f00:1), NAT64, 6to4 and ISATAP embeddings
            // of private/loopback addresses, which PHP's filter
            // treats as ordinary public IPv6.
            // IPv4-mapped ::ffff:a.b.c.d
            if ($zero(0, 9) && $b[10] === 0xff && $b[11] === 0xff) {
                return $this->isPublicIp($embedded(12));
            }
            // IPv4-translated ::ffff:0:a.b.c.d
            if ($zero(0, 7) && $b[8] === 0xff && $b[9] === 0xff && $b[10] === 0 && $b[11] === 0) {
                return $this->isPublicIp($embedded(12));
            }
            // IPv4-compatible ::a.b.c.d (incl. :: and ::1)
            if ($zero(0, 11)) {
                return $this->isPublicIp($embedded(12));
            }
            // NAT64 well-known prefix 64:ff9b::/96
            if ($b[0] === 0x00 && $b[1] === 0x64 && $b[2] === 0xff && $b[3] === 0x9b && $zero(4, 11)) {
                return $this->isPublicIp($embedded(12));
            }
            // NAT64 local-use 64:ff9b:1::/48 — embedding layout
            // varies by prefix length; reject outright.
            if ($b[0] === 0x00 && $b[1] === 0x64 && $b[2] === 0xff && $b[3] === 0x9b && $b[4] === 0x00 && $b[5] === 0x01) {
                return false;
            }
            // 6to4 2002::/16 embeds the IPv4 in bytes 2-5.
            if ($b[0] === 0x20 && $b[1] === 0x02) {
                return $this->isPublicIp($embedded(2));
            }
            // Teredo 2001:0000::/32 tunnels to an XOR-obfuscated
            // IPv4; never a legitimate webhook target.
            if ($b[0] === 0x20 && $b[1] === 0x01 && $b[2] === 0x00 && $b[3] === 0x00) {
                return false;
            }
            // ISATAP interface identifier ::0:5efe:a.b.c.d under any prefix.
            if ($b[8] === 0x00 && $b[9] === 0x00 && $b[10] === 0x5e && $b[11] === 0xfe) {
                return $this->isPublicIp($embedded(12));
            }

            // Global-unicast allowlist: 2000::/3 only. This rejects
            // unique-local (fc00::/7), link-local (fe80::/10),
            // multicast, loopback, unspecified and discard ranges
            // even where PHP's reserved-range filter is lenient.
            if (($b[0] & 0xe0) !== 0x20) {
                return false;
            }
            // Special ranges inside global unicast: documentation
            // 2001:db8::/32, benchmarking 2001:0002::/48, ORCHIDv2
            // 2001:0020::/28.
            if ($b[0] === 0x20 && $b[1] === 0x01
                && (($b[2] === 0x0d && $b[3] === 0xb8)
                    || ($b[2] === 0x00 && $b[3] === 0x02 && $b[4] === 0x00 && $b[5] === 0x00)
                    || ($b[2] === 0x00 && ($b[3] & 0xf0) === 0x20))) {
                return false;
            }

            return filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6 | $flags) !== false;
        }

        return false;
    }

    /**
     * POST $body to $url following validated redirects.
     *
     * @return array{status: ?int, body: ?string, error: ?string, duration_ms: int}
     */
    public function post(string $url, string $body, array $headers, int $timeoutSeconds): array
    {
        $started = microtime(true);
        $current = $url;
        $maxRedirects = (int) config('webhooks.max_redirects', 3);
        $cap = (int) config('webhooks.response_body_cap_bytes', 8192);

        for ($hop = 0; $hop <= $maxRedirects; $hop++) {
            $check = $this->validateUrl($current);
            if (! $check['ok']) {
                return $this->result(null, null, $check['error'], $started);
            }

            // Cap the response DURING download, not after, via the
            // Guzzle abstractions (raw CURLOPT_WRITEFUNCTION /
            // PROGRESSFUNCTION are rejected by Guzzle's conflicting-
            // options validation): a sink stream that spills past
            // $cap bytes out of memory, plus a progress callback that
            // aborts the transfer at a hard ceiling so a hostile
            // receiver cannot stream forever (bounded additionally by
            // the request timeout). Aborting loses the status code,
            // so the ceiling sits well above the stored-body cap:
            // ordinary oversized 2xx bodies still complete and count
            // as delivered, only abusive streams become errors.
            // Non-cURL handlers (Http::fake in tests) ignore sink /
            // progress and the body is truncated below.
            $tooLarge = false;
            $sink = null;
            try {
                $options = ['allow_redirects' => false, 'decode_content' => false]
                    + $this->downloadCapOptions($cap, $tooLarge, $sink);
                $pin = $this->curlPinOptions($current, $check['ips']);
                if ($pin !== []) {
                    $options['curl'] = $pin;
                }
                $request = Http::timeout(max(1, $timeoutSeconds))
                    ->withHeaders($headers)
                    ->withOptions($options);

                $response = $request->withBody($body, 'application/json')->post($current);
            } catch (\Throwable $e) {
                if (is_resource($sink)) {
                    fclose($sink);
                }
                if ($tooLarge) {
                    return $this->result(null, null, 'Webhook response exceeded the size cap.', $started);
                }

                return $this->result(null, null, $e->getMessage(), $started);
            }

            // Read back at most $cap bytes from the sink; handlers that
            // ignored it (tests) fall back to truncating the body.
            $captured = '';
            if (is_resource($sink)) {
                rewind($sink);
                $captured = (string) stream_get_contents($sink, $cap);
                fclose($sink);
            }

            if (in_array($response->status(), [301, 302, 303, 307, 308], true) && $response->header('Location')) {
                if ($hop === $maxRedirects) {
                    return $this->result($response->status(), null, 'Too many redirects.', $started);
                }
                $next = $this->resolveRedirect($current, $response->header('Location'));
                // Validate the redirect target before anything else, so a
                // bounce to a private/metadata address is reported (and
                // blocked) as the SSRF attempt it is, not as a generic
                // cross-origin refusal.
                $nextCheck = $this->validateUrl($next);
                if (! $nextCheck['ok']) {
                    return $this->result(null, null, $nextCheck['error'], $started);
                }
                // Never forward the signed body/signature headers to
                // a different origin via redirect.
                if (parse_url($next, PHP_URL_HOST) !== parse_url($current, PHP_URL_HOST)) {
                    return $this->result($response->status(), null, 'Cross-origin webhook redirect refused.', $started);
                }
                $current = $next;
                continue;
            }

            $responseBody = $captured !== '' ? $captured : substr((string) $response->body(), 0, $cap);

            return $this->result($response->status(), $responseBody, null, $started);
        }

        return $this->result(null, null, 'Too many redirects.', $started);
    }

    /** @return array<int,string> */
    private function resolve(string $host): array
    {
        if ($this->resolver !== null) {
            return array_values(array_filter(($this->resolver)($host)));
        }
        // All production resolution goes through the DnsResolver seam
        // (container-injected; lazily resolved when constructed bare) so
        // tests can bind a deterministic stub instead of hitting live DNS.
        $this->dnsResolver ??= app(DnsResolver::class);

        return $this->dnsResolver->resolveAll($host);
    }

    private function curlPinOptions(string $url, array $ips): array
    {
        if (! defined('CURLOPT_RESOLVE') || $ips === []) {
            return [];
        }
        $parts = parse_url($url);
        $host = trim($parts['host'] ?? '', '[]');
        if ($host === '' || filter_var($host, FILTER_VALIDATE_IP)) {
            return [];
        }
        $port = $parts['port'] ?? (($parts['scheme'] ?? 'https') === 'https' ? 443 : 80);
        // Prefer IPv4 for pinning; cURL accepts one entry per host:port.
        $ip = collect($ips)->first(fn ($i) => filter_var($i, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) ?? $ips[0];

        return [CURLOPT_RESOLVE => ["{$host}:{$port}:{$ip}"]];
    }

    /**
     * Guzzle request options bounding a webhook response download:
     * 'sink' is a temp stream holding at most $cap bytes in memory
     * (overflow spills to a temp file, itself bounded by the progress
     * abort), and 'progress' throws once more than max($cap, 256 KiB)
     * has downloaded, which Guzzle turns into a transfer abort.
     * Extracted (protected) so tests can drive the callback directly.
     *
     * @param  resource|null  $sink
     * @return array<string,mixed>
     */
    protected function downloadCapOptions(int $cap, bool &$tooLarge, &$sink): array
    {
        $hardCeiling = max($cap, 262144);
        $sink = fopen('php://temp/maxmemory:'.max(1, $cap), 'w+');

        return [
            'sink' => $sink,
            'progress' => function ($downloadTotal, $downloaded) use ($hardCeiling, &$tooLarge): void {
                if ($downloaded > $hardCeiling) {
                    $tooLarge = true;
                    throw new \RuntimeException('Webhook response exceeded the size cap.');
                }
            },
        ];
    }

    private function resolveRedirect(string $from, string $location): string
    {
        if (parse_url($location, PHP_URL_SCHEME)) {
            return $location;
        }
        $parts = parse_url($from);
        $base = $parts['scheme'].'://'.$parts['host'].(isset($parts['port']) ? ':'.$parts['port'] : '');
        if (str_starts_with($location, '//')) {
            return $parts['scheme'].':'.$location;
        }
        if (str_starts_with($location, '/')) {
            return $base.$location;
        }
        $dir = rtrim(dirname($parts['path'] ?? '/'), '/');

        return $base.$dir.'/'.$location;
    }

    private function fail(string $error): array
    {
        return ['ok' => false, 'error' => $error, 'ips' => []];
    }

    private function result(?int $status, ?string $body, ?string $error, float $started): array
    {
        return [
            'status' => $status,
            'body' => $body,
            'error' => $error,
            'duration_ms' => (int) round((microtime(true) - $started) * 1000),
        ];
    }
}

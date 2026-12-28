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
            // IPv4-mapped IPv6: judge by the embedded IPv4.
            if (preg_match('/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i', $ip, $m)) {
                return $this->isPublicIp($m[1]);
            }
            $packed = inet_pton($ip);
            if ($packed !== false && (ord($packed[0]) & 0xfe) === 0xfc) { // fc00::/7 unique-local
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

            try {
                $request = Http::timeout(max(1, $timeoutSeconds))
                    ->withHeaders($headers)
                    ->withOptions(['allow_redirects' => false]);

                $pin = $this->curlPinOptions($current, $check['ips']);
                if ($pin !== []) {
                    $request = $request->withOptions(['curl' => $pin]);
                }

                $response = $request->withBody($body, 'application/json')->post($current);
            } catch (\Throwable $e) {
                return $this->result(null, null, $e->getMessage(), $started);
            }

            if (in_array($response->status(), [301, 302, 303, 307, 308], true) && $response->header('Location')) {
                if ($hop === $maxRedirects) {
                    return $this->result($response->status(), null, 'Too many redirects.', $started);
                }
                $current = $this->resolveRedirect($current, $response->header('Location'));
                continue;
            }

            return $this->result($response->status(), substr((string) $response->body(), 0, $cap), null, $started);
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

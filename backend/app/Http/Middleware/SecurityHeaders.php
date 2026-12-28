<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Global security headers — CSP for images, HSTS, etc.
 *
 * img-src 'self' + storage hosts (S3, APP_URL) + data: for FileReader previews.
 *
 * Host sources are built only from strictly validated origins: a malformed
 * configured URL (whitespace, underscore host, userinfo, non-http scheme)
 * is dropped rather than interpolated, so a typo'd env var can never emit a
 * broken CSP header. (Live 2026-12-28: FRONTEND_URL produced a malformed
 * frontend origin with spaces/underscore in img-src.)
 *
 * X-Frame-Options / X-Content-Type-Options / Referrer-Policy are also added
 * by nginx (backend/docker/nginx.conf) for static files; nginx hides the
 * upstream copies on PHP responses so each header appears exactly once.
 */
class SecurityHeaders
{
    public function handle(Request $request, Closure $next): Response
    {
        $response = $next($request);

        $cspHosts = implode(' ', self::cspHostSources([
            config('app.url'),
            config('filesystems.disks.s3.url'),
            config('filesystems.disks.s3.endpoint'),
            env('AWS_URL'),
            config('app.frontend_url', env('FRONTEND_URL')),
        ]));

        if (!$response->headers->has('Content-Security-Policy')) {
            $response->headers->set('Content-Security-Policy', trim("img-src 'self' $cspHosts data: blob:; default-src 'self'; frame-ancestors 'none'"));
        }
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $response->headers->set('X-Frame-Options', 'DENY');
        $response->headers->set('Referrer-Policy', 'strict-origin-when-cross-origin');

        if (app()->environment('production') && $request->isSecure()) {
            $response->headers->set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
        }

        return $response;
    }

    /**
     * Validated CSP host-sources ("https://host[:port]") from configured URLs.
     * Anything that is not a clean http(s) origin is dropped.
     *
     * @param  array<int, mixed>  $urls
     * @return array<int, string>
     */
    public static function cspHostSources(array $urls): array
    {
        $sources = [];
        foreach ($urls as $url) {
            if (!is_string($url)) {
                continue;
            }
            $url = trim($url);
            if ($url === '' || preg_match('/[\s\x00-\x1F\x7F]/', $url)) {
                continue;
            }
            $parts = parse_url($url);
            if ($parts === false || empty($parts['host']) || isset($parts['user']) || isset($parts['pass'])) {
                continue;
            }
            $scheme = strtolower($parts['scheme'] ?? '');
            if ($scheme !== 'https' && $scheme !== 'http') {
                continue;
            }
            $host = strtolower(rtrim($parts['host'], '.'));
            $isHostname = (bool) preg_match('/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/', $host);
            $isIpv6 = str_starts_with($host, '[') && str_ends_with($host, ']')
                && filter_var(trim($host, '[]'), FILTER_VALIDATE_IP, FILTER_FLAG_IPV6) !== false;
            if (!$isHostname && !$isIpv6) {
                continue;
            }
            $port = isset($parts['port']) ? ':' . $parts['port'] : '';
            $sources[] = $scheme . '://' . $host . $port;
        }

        return array_values(array_unique($sources));
    }
}

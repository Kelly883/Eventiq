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

        // CSP violation reporting: the intake endpoint already
        // exists (POST /api/csp-report, throttled, aggregate-only);
        // wire report-uri (legacy) + report-to/Reporting-Endpoints
        // (Reporting API) to it. Absolute URL from APP_URL when
        // configured, same-origin path otherwise.
        $appUrl = rtrim((string) config('app.url'), '/');
        $reportUrl = (parse_url($appUrl, PHP_URL_HOST) ? $appUrl : '').'/api/csp-report';
        $reportDirectives = "report-uri $reportUrl; report-to csp-endpoint";
        if (!$response->headers->has('Content-Security-Policy')) {
            $response->headers->set('Content-Security-Policy', trim("img-src 'self' $cspHosts data: blob:; default-src 'self'; frame-ancestors 'none'; $reportDirectives"));
        } elseif (!str_contains((string) $response->headers->get('Content-Security-Policy'), 'report-to')) {
            // Endpoint-specific CSP (banner sandbox, email preview):
            // keep it, just add reporting.
            $response->headers->set(
                'Content-Security-Policy',
                rtrim((string) $response->headers->get('Content-Security-Policy'), '; ').'; '.$reportDirectives
            );
        }
        if (!$response->headers->has('Reporting-Endpoints')) {
            $response->headers->set('Reporting-Endpoints', 'csp-endpoint="'.$reportUrl.'"');
        }
        if (!$response->headers->has('Report-To')) {
            $response->headers->set('Report-To', json_encode([
                'group' => 'csp-endpoint',
                'max_age' => 86400,
                'endpoints' => [['url' => $reportUrl]],
            ]));
        }
        $response->headers->set('X-Content-Type-Options', 'nosniff');
        $response->headers->set('X-Frame-Options', 'DENY');
        $response->headers->set('Referrer-Policy', 'strict-origin-when-cross-origin');
        if (!$response->headers->has('Permissions-Policy')) {
            $response->headers->set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
        }

        // Authenticated API responses must never be stored by
        // browsers/shared caches (tokens, orders, tickets, PII).
        // Respect an explicit public Cache-Control from the
        // controller (public event/calendar/banner payloads);
        // otherwise credential-bearing API/GraphQL requests — and
        // auth endpoints whose responses carry tokens — are
        // no-store.
        $cacheControl = (string) $response->headers->get('Cache-Control', '');
        $isApi = $request->is('api/*') || $request->is('graphql') || $request->is('graphql/*');
        if ($isApi && !str_contains($cacheControl, 'public')) {
            $credentialed = $request->user() !== null
                || $request->headers->has('Authorization')
                || $request->headers->has('X-Api-Key')
                || $request->is('api/auth/*')
                || $request->is('api/login')
                || $request->is('api/register');
            if ($credentialed) {
                $response->headers->set('Cache-Control', 'no-store, private');
            }
        }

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

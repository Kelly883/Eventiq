<?php

namespace Tests\Feature;

use App\Http\Middleware\SecurityHeaders;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Tests\TestCase;

class SecurityHeadersFixTest extends TestCase
{
    public function test_malformed_origins_are_dropped_from_csp_hosts(): void
    {
        $sources = SecurityHeaders::cspHostSources([
            'https://eventiq-qvh2.onrender.com',
            // Live malformed FRONTEND_URL shape: spaces + underscore host.
            'https://eventiq-_        frontend.onrender.com',
            'https://bad_host.example.com',
            'https://user:pass@example.com',
            'javascript://example.com',
            'not a url',
            '',
            null,
            'https://pub-abc.r2.dev/',
            'https://eventiq-qvh2.onrender.com', // duplicate
            'http://localhost:3000',
        ]);

        $this->assertSame([
            'https://eventiq-qvh2.onrender.com',
            'https://pub-abc.r2.dev',
            'http://localhost:3000',
        ], $sources);
    }

    public function test_middleware_emits_single_clean_headers(): void
    {
        config(['app.url' => 'https://eventiq-qvh2.onrender.com']);
        config(['app.frontend_url' => 'https://eventiq-_        frontend.onrender.com']);

        $response = (new SecurityHeaders)->handle(
            Request::create('https://eventiq-qvh2.onrender.com/version'),
            fn () => new Response('ok')
        );

        $csp = $response->headers->get('Content-Security-Policy');
        $this->assertStringContainsString("img-src 'self' https://eventiq-qvh2.onrender.com", $csp);
        $this->assertStringNotContainsString('_', $csp);
        $this->assertDoesNotMatchRegularExpression('/\s{2,}/', $csp);
        $this->assertSame('DENY', $response->headers->get('X-Frame-Options'));
        $this->assertSame('nosniff', $response->headers->get('X-Content-Type-Options'));
        $this->assertSame('strict-origin-when-cross-origin', $response->headers->get('Referrer-Policy'));
    }

    public function test_nginx_dedupes_app_headers_and_frontend_headers_defined(): void
    {
        $nginx = file_get_contents(base_path('docker/nginx.conf'));
        $this->assertStringContainsString('add_header X-Frame-Options "DENY"', $nginx);
        $this->assertStringNotContainsString('SAMEORIGIN', $nginx);
        foreach (['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy'] as $h) {
            $this->assertStringContainsString("fastcgi_hide_header $h;", $nginx);
        }

        $render = file_get_contents(base_path('../render.yaml'));
        foreach (['Content-Security-Policy-Report-Only', 'X-Frame-Options', 'Referrer-Policy', 'challenges.cloudflare.com'] as $needle) {
            $this->assertStringContainsString($needle, $render);
        }
        $index = file_get_contents(base_path('../frontend/index.html'));
        $this->assertStringContainsString('name="referrer" content="strict-origin-when-cross-origin"', $index);
    }
}

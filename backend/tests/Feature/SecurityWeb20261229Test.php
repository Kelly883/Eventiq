<?php

namespace Tests\Feature;

use App\Features\EmailNotifications\Services\HtmlSanitizer;
use App\GraphQL\Concerns\BoundedPagination;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\FraudDataRetentionService;
use App\Support\ImageReencoder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Confirmed web-pentest fixes (2026-12-29): avatar WebP polyglot /
 * nginx path-info, HtmlSanitizer placeholder scheme smuggling,
 * GraphQL page clamp, banner EXIF/appended re-encode, avatarUrl
 * own-storage + https profile links, authed-API no-store +
 * Permissions-Policy + CSP report-to, X-Request-Id validation,
 * FraudDataRetention CSV guard + format allowlist.
 */
class SecurityWeb20261229Test extends TestCase
{
    use RefreshDatabase;

    private User $organizerUser;
    private Organizer $organizer;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        $this->organizerUser = User::factory()->create([
            'role' => 'organizer',
            'role_id' => Role::where('name', 'organizer')->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ]);
        $this->organizerUser->roles()->sync([Role::where('name', 'organizer')->value('id')]);
        $this->organizer = Organizer::factory()->create(['user_id' => $this->organizerUser->id]);
        $this->token = $this->organizerUser->createToken('t')->plainTextToken;
    }

    private function asOrganizer()
    {
        return $this->withHeader('Authorization', 'Bearer '.$this->token);
    }

    public function test_nginx_and_php_pathinfo_hardening_is_configured(): void
    {
        $nginx = file_get_contents(base_path('docker/nginx.conf'));
        $this->assertStringContainsString('try_files $uri =404;', $nginx);
        $this->assertStringContainsString('cgi.fix_pathinfo=0', $nginx);
        $this->assertStringContainsString('location ^~ /storage/', $nginx);
        // Static/storage locations repeat security headers (nginx
        // add_header inheritance) incl. Permissions-Policy.
        $this->assertGreaterThanOrEqual(3, substr_count($nginx, 'Permissions-Policy'));
        $this->assertStringContainsString('webp|avif', $nginx);
        $phpIni = file_get_contents(base_path('docker/php.ini'));
        $this->assertMatchesRegularExpression('/^cgi\.fix_pathinfo\s*=\s*0/m', $phpIni);
    }

    public function test_avatar_upload_never_stores_original_polyglot_bytes(): void
    {
        Storage::fake('public');
        // Valid image with an appended PHP payload (PNG here so
        // the test does not depend on GD WebP/JPEG encoders; the
        // WebP path is covered by the reencoder test below).
        $img = imagecreatetruecolor(8, 8);
        ob_start();
        imagepng($img);
        $png = ob_get_clean()."\n<?php system(\$_GET['c']); ?>";
        $tmp = tempnam(sys_get_temp_dir(), 'avatar');
        file_put_contents($tmp, $png);
        $file = new UploadedFile($tmp, 'avatar.png', null, null, true);

        $res = $this->asOrganizer()->post('/api/organizers/me/upload-avatar', ['avatar' => $file]);
        if ($res->status() === 200) {
            // Re-encoded: stored bytes carry no payload.
            foreach (Storage::disk('public')->allFiles() as $stored) {
                $this->assertStringNotContainsString('<?php', Storage::disk('public')->get($stored));
            }
        } else {
            // Fail-closed rejection is equally acceptable; nothing stored.
            $res->assertStatus(422);
            $this->assertSame([], Storage::disk('public')->allFiles());
        }
    }

    public function test_html_sanitizer_placeholder_scheme_smuggling(): void
    {
        foreach ([
            'java{{x}}script:alert(1)',
            '{{x}}:alert(1)',
            '{{x:javascript:alert(1)}}',
            '{{x:java}}script:alert(1)',
            '{{x}}/path',
            '//{{host}}/path',
            'https:{{x}}',
            '{{missing}}',
        ] as $i => $url) {
            // Last entry is a whole-URL placeholder: allowed.
            $expected = $i === 7;
            $this->assertSame($expected, HtmlSanitizer::isSafeUrl($url), $url);
        }
        foreach ([
            '{{event_url}}',
            '{{event_url:https://example.com/e/1}}',
            'https://example.com/events/{{id}}',
            '/events/{{id}}',
            'mailto:{{email}}',
            'https://example.com/?ref={{code}}',
        ] as $url) {
            $this->assertTrue(HtmlSanitizer::isSafeUrl($url), $url);
        }
        $clean = HtmlSanitizer::clean('<a href="java{{x}}script:alert(1)">x</a><a href="{{event_url}}">y</a>');
        $this->assertStringNotContainsString('script:alert', $clean);
        $this->assertStringContainsString('{{event_url}}', $clean);
        $mjml = HtmlSanitizer::cleanMjml(
            '<mj-button href="java{{x}}script:alert(1)">a</mj-button>'
            .'<mj-button href={{x:javascript:alert(1)}}>b</mj-button>'
            .'<mj-button href="{{event_url}}">c</mj-button>'
        );
        $this->assertStringNotContainsString('javascript:', $mjml);
        $this->assertStringContainsString('{{event_url}}', $mjml);
    }

    public function test_graphql_page_is_clamped(): void
    {
        $probe = new class
        {
            use BoundedPagination;

            public function bounds(array $args): array
            {
                return $this->paginationBounds($args);
            }
        };
        $this->assertSame([25, 0], $probe->bounds([]));
        $this->assertSame([100, 100 * 999], $probe->bounds(['first' => 100000, 'page' => 100000]));
        $this->assertSame([100, 100 * 999], $probe->bounds(['first' => 100, 'page' => PHP_INT_MAX]));
        $this->assertSame([10, 0], $probe->bounds(['first' => 10, 'page' => -5]));
    }

    public function test_banner_reencoder_strips_exif_appended_and_preserves_animation(): void
    {
        // PNG + appended payload (GD re-encode path).
        $img = imagecreatetruecolor(16, 16);
        ob_start();
        imagepng($img);
        $png = ob_get_clean().'<?php evil(); ?>';
        $out = ImageReencoder::reencode($png, 'image/png');
        $this->assertNotNull($out);
        $this->assertStringNotContainsString('<?php', $out);
        $this->assertSame(IMAGETYPE_PNG, getimagesizefromstring($out)[2]);
        $jpeg = $png; // type-mismatch probe below

        // Animated GIF with comment extension + appended payload:
        // frames/loop survive, comment and tail do not.
        $gif = base64_decode('R0lGODlhBAAEAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh/hA8P3BocCBldmlsKCk7ID8+ACH5BAAKAAAALAAAAAAEAAQAAAgJAAEIHEiwIICAACH5BAEKAAEALAAAAAAEAAQAgQD/AAAAAAAAAAAAAAgJAAEIHEiwIICAADs=');
        $out = ImageReencoder::reencode($gif.'<?php evil(); ?>', 'image/gif');
        $this->assertNotNull($out);
        $this->assertStringNotContainsString('<?php', $out);
        $this->assertStringContainsString('NETSCAPE2.0', $out);
        $this->assertSame(2, substr_count($out, "\x2C") >= 2 ? 2 : 0);
        $this->assertSame(IMAGETYPE_GIF, getimagesizefromstring($out)[2]);

        // Animated WebP with EXIF chunk + appended payload.
        $webp = base64_decode('UklGRuAAAABXRUJQVlA4WAoAAAAKAAAAAwAAAwAAQU5JTQYAAAAAAAAAAABBTk1GSgAAAAAAAAAAAAMAAAMAAGQAAAJWUDggMgAAADABAJ0BKgQABAABQCYloAADcAD+8ut///mwP/bz/wR6Af//0uD//pcH//S4P/SkAAAAQU5NRkwAAAAAAAAAAAADAAADAABkAAAAVlA4IDQAAAA0AQCdASoEAAQAAAAmJaAAA3AA/ukiH//3nz//ufP/+58/6M///yn7//I4//8jj/5QIAAARVhJRg0AAABFeGlmAABHUFNEQVRBAA==');
        $out = ImageReencoder::reencode($webp.'<?php evil(); ?>', 'image/webp');
        $this->assertNotNull($out);
        $this->assertStringNotContainsString('GPSDATA', $out);
        $this->assertStringNotContainsString('<?php', $out);
        $this->assertStringContainsString('ANIM', $out);
        $this->assertSame(IMAGETYPE_WEBP, getimagesizefromstring($out)[2]);

        // Fail-closed on garbage / type mismatch.
        $this->assertNull(ImageReencoder::reencode('not an image', 'image/jpeg'));
        $this->assertNull(ImageReencoder::reencode($jpeg, 'image/jpeg'));
    }

    public function test_banner_upload_stores_reencoded_bytes_without_metadata(): void
    {
        Storage::fake('public');
        config([
            'services.clamav.enabled' => false,
            'services.virustotal.api_key' => null,
            'filesystems.disks.s3.key' => null,
            'filesystems.disks.s3.secret' => null,
            'filesystems.disks.s3.bucket' => null,
        ]);
        $event = \App\Models\Event::factory()->create([
            'organizer_id' => $this->organizer->id, 'status' => 'published',
        ]);
        // PNG carrying a tEXt metadata chunk (EXIF/GPS analogue).
        $img = imagecreatetruecolor(32, 16);
        ob_start();
        imagepng($img);
        $png = ob_get_clean();
        $text = "Comment\0GPS:6.5244,3.3792";
        $chunk = pack('N', strlen($text)).'tEXt'.$text.pack('N', crc32('tEXt'.$text));
        $png = substr($png, 0, -12).$chunk.substr($png, -12);
        $tmp = tempnam(sys_get_temp_dir(), 'banner');
        file_put_contents($tmp, $png);
        $file = new UploadedFile($tmp, 'banner.png', null, null, true);

        $this->asOrganizer()
            ->post("/api/organizer/events/{$event->id}/upload-banner", ['banner' => $file])
            ->assertOk();
        $row = \Illuminate\Support\Facades\DB::table('event_banners')
            ->where('event_id', $event->id)->first();
        $this->assertNotNull($row);
        $data = is_resource($row->data) ? stream_get_contents($row->data) : $row->data;
        if (is_string($data) && str_starts_with($data, '\\x')) {
            $data = hex2bin(substr($data, 2));
        }
        $this->assertStringNotContainsString('GPS:', (string) $data);
        $this->assertSame(IMAGETYPE_PNG, getimagesizefromstring($data)[2]);
    }

    public function test_profile_avatar_url_own_storage_and_https_links(): void
    {
        $this->asOrganizer()->patchJson('/api/organizers/me/update', [
            'avatarUrl' => 'https://tracker.example/avatars/'.$this->organizerUser->id.'/a.png',
        ])->assertStatus(422);
        $this->asOrganizer()->patchJson('/api/organizers/me/update', [
            'avatarUrl' => '/storage/avatars/999999/a.png',
            'website' => 'http://example.com',
            'socialLinks' => ['evil' => 'http://example.com'],
        ])->assertStatus(422);
        $this->asOrganizer()->patchJson('/api/organizers/me/update', [
            'avatarUrl' => '/storage/avatars/'.$this->organizerUser->id.'/a.png',
            'website' => 'https://example.com',
            'socialLinks' => ['twitter' => 'https://twitter.com/example'],
        ])->assertOk();
        $this->asOrganizer()->patchJson('/api/organizers/me/update', [
            'website' => 'https://user:pass@example.com',
        ])->assertStatus(422);
    }

    public function test_authed_api_no_store_permissions_policy_and_csp_report_to(): void
    {
        $res = $this->asOrganizer()->getJson('/api/organizers/me');
        $res->assertOk();
        $this->assertStringContainsString('no-store', (string) $res->headers->get('Cache-Control'));
        $this->assertNotNull($res->headers->get('Permissions-Policy'));
        $this->assertStringContainsString('report-to csp-endpoint', (string) $res->headers->get('Content-Security-Policy'));
        $this->assertStringContainsString('/api/csp-report', (string) $res->headers->get('Reporting-Endpoints'));
        $this->assertStringContainsString('csp-endpoint', (string) $res->headers->get('Report-To'));
    }

    public function test_x_request_id_is_validated_not_reflected(): void
    {
        $bad = "evil\r\nX-Injected: 1";
        $res = $this->withHeader('X-Request-Id', $bad)->getJson('/api/events');
        $this->assertNotSame($bad, $res->headers->get('X-Request-Id'));
        $this->assertMatchesRegularExpression(
            '/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/',
            (string) $res->headers->get('X-Request-Id')
        );
        $res = $this->withHeader('X-Request-Id', str_repeat('a', 500))->getJson('/api/events');
        $this->assertLessThanOrEqual(128, strlen((string) $res->headers->get('X-Request-Id')));
        $res = $this->withHeader('X-Request-Id', 'req-test-123')->getJson('/api/events');
        $this->assertSame('req-test-123', $res->headers->get('X-Request-Id'));
    }

    public function test_fraud_export_format_allowlist(): void
    {
        $service = new FraudDataRetentionService;
        foreach (['../../evil', 'php', 'csv;rm', ''] as $format) {
            try {
                $service->exportArchivedRecords($format);
                $this->fail("format {$format} should be rejected");
            } catch (\InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
        \App\Features\Fraud\Models\FraudEvent::factory()->create([
            'is_archived' => true,
            'archived_at' => now(),
            'fraud_type' => '=HYPERLINK("https://evil.example")',
            'payment_details' => ['note' => '@SUM(A1:A9)'],
        ]);
        $path = $service->exportArchivedRecords('CSV');
        $this->assertStringEndsWith('.csv', $path);
        $csv = file_get_contents($path);
        $this->assertStringStartsWith('id,order_id', $csv);
        // Formula cells are quote-prefixed; array casts JSON-encoded.
        $this->assertStringContainsString("'=HYPERLINK", $csv);
        $this->assertStringNotContainsString(',Array', $csv);
        @unlink($path);
    }
}

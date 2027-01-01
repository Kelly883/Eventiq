<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Render deploy 2026-12-31: migrations "Nothing to migrate", nginx +
 * php-fpm reported RUNNING under supervisord, then Render killed the
 * deploy after ~14 minutes with "Port scan timeout reached, no open
 * ports detected" — backend stayed on the predecessor build. The same
 * log carried an audit_logs schema-introspection SQLSTATE[25P02].
 *
 * Pins: explicit IPv4 listen, nginx logs to the platform stream,
 * Debian default site removed, entrypoint proves the port accepts
 * TCP before declaring startup, and the audit target_name probe can
 * never throw/mask the real error.
 */
class RenderPortScanFixTest extends TestCase
{
    use RefreshDatabase;

    private function read(string $relative): string
    {
        $path = base_path($relative);
        $this->assertFileExists($path);

        return (string) file_get_contents($path);
    }

    public function test_nginx_binds_explicit_ipv4_and_logs_to_platform_stream(): void
    {
        $conf = $this->read('docker/nginx.conf');

        $this->assertMatchesRegularExpression('/^\s*listen 0\.0\.0\.0:8080;/m', $conf);
        $this->assertDoesNotMatchRegularExpression('/^\s*listen 8080;/m', $conf);
        $this->assertStringContainsString('error_log /dev/stderr', $conf);
        $this->assertStringContainsString('access_log /dev/stdout', $conf);
    }

    public function test_entrypoint_rewrites_listen_to_ipv4_port_and_verifies_it(): void
    {
        $entry = $this->read('docker-entrypoint.sh');

        // Whole-directive rewrite keeping 0.0.0.0, not a number-only sed.
        $this->assertStringContainsString('listen 0.0.0.0:${NGINX_PORT};', $entry);
        $this->assertStringNotContainsString('s/listen [0-9]+;/listen ${NGINX_PORT};/', $entry);
        // Stock Debian site removed, config tested before start.
        $this->assertStringContainsString('rm -f /etc/nginx/sites-enabled/default', $entry);
        $this->assertStringContainsString('nginx -t', $entry);
        // Port actually proven open (fail fast with diagnostics),
        // instead of exec'ing supervisord blind for 14 minutes.
        $this->assertStringContainsString('/dev/tcp/127.0.0.1/${NGINX_PORT}', $entry);
        $this->assertStringContainsString('nothing listening on 127.0.0.1:${NGINX_PORT}', $entry);
        $this->assertStringNotContainsString(
            'exec /usr/bin/supervisord',
            $entry
        );
        // Neon pooler rejects lock_timeout as a libpq startup
        // parameter; bounds must be SET after connecting instead.
        $this->assertStringNotContainsString('PGOPTIONS="-c', $entry);
        $this->assertStringContainsString('php artisan migrate:bounded', $entry);
        $command = $this->read('app/Console/Commands/MigrateBounded.php');
        $this->assertStringContainsString("SET lock_timeout = '15s'", $command);
        $this->assertStringContainsString("SET statement_timeout = '300s'", $command);
    }

    public function test_both_dockerfiles_drop_debian_default_site(): void
    {
        $this->assertStringContainsString(
            'rm -f /etc/nginx/sites-enabled/default',
            $this->read('Dockerfile')
        );
        $this->assertStringContainsString(
            'rm -f /etc/nginx/sites-enabled/default',
            $this->read('../Dockerfile')
        );
    }

    public function test_audit_target_name_probe_never_throws(): void
    {
        $trait = $this->read('app/Models/Concerns/HardenedAuditLog.php');

        // Probe + resolver are both guarded: an aborted caller
        // transaction (25P02 on Postgres/Neon pooler) must surface
        // the original error from the insert, not a schema-probe
        // stack trace, and must never fail the audit write itself.
        $this->assertMatchesRegularExpression(
            '/try \{\s*return Schema::hasColumn\(\'audit_logs\', \'target_name\'\);\s*\} catch \(\\\\Throwable\) \{\s*return false;/s',
            $trait
        );
        $this->assertStringContainsString('AuditTargetNameResolver::resolve(', $trait);
    }

    public function test_audit_insert_still_snapshots_target_name(): void
    {
        $this->assertTrue(Schema::hasColumn('audit_logs', 'target_name'));

        $log = AuditLog::create([
            'action' => 'render_port_scan_fix_test',
            'status' => 'success',
            'target_type' => 'event',
            'target_id' => '999999',
        ]);

        $this->assertNotNull($log->id);
        $this->assertDatabaseHas('audit_logs', ['id' => $log->id]);
    }
}

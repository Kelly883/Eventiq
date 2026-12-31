<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use App\Services\VirusScanning\ClamAvVirusScanner;
use App\Support\AuditClassification;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\Process;
use Tests\TestCase;

class SecurityAudit106To113Test extends TestCase
{
    use RefreshDatabase;

    /** #106: clamscan runs via Process with a bounded timeout, no shell. */
    public function test_106_clamscan_invocations_have_timeout(): void
    {
        $binary = tempnam(sys_get_temp_dir(), 'clamscan-');
        file_put_contents($binary, "#!/bin/sh\necho 'ClamAV 1.0'\nexit 0\n");
        chmod($binary, 0755);
        Config::set('services.clamav.path', $binary);
        Config::set('services.clamav.timeout', 9999); // clamped to 60

        Process::fake([
            '*' => Process::result(output: 'ClamAV 1.0', exitCode: 0),
        ]);

        $scanner = new ClamAvVirusScanner;
        $this->assertTrue($scanner->isAvailable());

        $file = UploadedFile::fake()->create('avatar.png', 10, 'image/png');
        $result = $scanner->scan($file);
        $this->assertTrue($result->isClean);

        Process::assertRan(function ($process) use ($binary) {
            // Argument-array command (no shell string) and a timeout.
            return is_array($process->command)
                && $process->command[0] === $binary
                && $process->timeout !== null
                && $process->timeout <= 60;
        });

        @unlink($binary);
    }

    /** #107: credential/export/webhook audit actions are not internal. */
    public function test_107_credential_audit_actions_classification(): void
    {
        $this->assertSame('restricted', AuditClassification::forAction('api_key_created'));
        $this->assertSame('restricted', AuditClassification::forAction('api_key_rotated'));
        $this->assertSame('confidential', AuditClassification::forAction('api_key_revoked'));
        $this->assertSame('confidential', AuditClassification::forAction('check_in_export'));
        $this->assertSame('confidential', AuditClassification::forAction('webhook_auto_disabled'));
        // Pattern floor for future writers.
        $this->assertSame('confidential', AuditClassification::forAction('api_key_scopes_changed'));
        $this->assertSame('confidential', AuditClassification::forAction('attendee_export'));
        $this->assertSame('confidential', AuditClassification::forAction('password_changed'));
        $this->assertSame('internal', AuditClassification::forAction('event_viewed'));
    }

    /** #107: direct writers stamping 'internal' cannot lower the floor. */
    public function test_107_direct_audit_create_cannot_stamp_internal(): void
    {
        $log = AuditLog::create([
            'action' => 'api_key_created',
            'target_type' => 'api_key',
            'target_id' => 'key-1',
            'status' => 'success',
            'compliance_classification' => 'internal',
        ]);
        $this->assertSame('restricted', $log->fresh()->compliance_classification);

        $log2 = AuditLog::create([
            'action' => 'webhook_auto_disabled',
            'target_type' => 'webhook',
            'target_id' => 'wh-1',
            'status' => 'failure',
            'compliance_classification' => 'internal',
        ]);
        $this->assertSame('confidential', $log2->fresh()->compliance_classification);
    }

    /** #113: render.yaml must not trust the whole forwarded chain. */
    public function test_113_render_yaml_does_not_trust_all_proxies(): void
    {
        $yaml = file_get_contents(base_path('../render.yaml'));
        $this->assertStringNotContainsString("TRUSTED_PROXIES\n        value: \"*\"", $yaml);
        $this->assertStringContainsString('value: "REMOTE_ADDR"', $yaml);

        $bootstrap = file_get_contents(base_path('bootstrap/app.php'));
        $this->assertStringContainsString("'REMOTE_ADDR'", $bootstrap);
        $this->assertStringNotContainsString("trustProxies(\n                at: \$trustedProxies === '*'", $bootstrap);
    }
}

<?php

namespace Tests\Feature;

use App\Support\ObjectStorage;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class InfraAudit20261229Test extends TestCase
{
    private function configureS3(?string $url): void
    {
        config([
            'app.url' => 'https://eventiq-qvh2.onrender.com',
            'filesystems.disks.s3.key' => 'test-key',
            'filesystems.disks.s3.secret' => 'test-secret',
            'filesystems.disks.s3.bucket' => 'eventiq',
            'filesystems.disks.s3.url' => $url,
        ]);
    }

    public function test_object_storage_requires_key_secret_and_bucket(): void
    {
        $this->configureS3('https://cdn.example.com');
        $this->assertTrue(ObjectStorage::configured());

        config(['filesystems.disks.s3.secret' => null]);
        $this->assertFalse(ObjectStorage::configured());
        $this->assertFalse(ObjectStorage::publicUrlIsDurable());
    }

    public function test_app_host_aws_url_is_not_durable_public_storage(): void
    {
        // AWS_URL pointing at the app's ephemeral /storage minted
        // dead avatar/banner URLs after redeploy (2026-12-28).
        $this->configureS3('https://eventiq-qvh2.onrender.com/storage');
        $this->assertTrue(ObjectStorage::configured());
        $this->assertFalse(ObjectStorage::publicUrlIsDurable());

        $this->configureS3('https://pub-example.r2.dev');
        $this->assertTrue(ObjectStorage::publicUrlIsDurable());

        $this->configureS3(null);
        $this->assertTrue(ObjectStorage::publicUrlIsDurable());
    }

    public function test_private_disk_is_separate_bucket_and_fails_closed(): void
    {
        Storage::fake('s3');
        Storage::fake('s3_private');
        Storage::fake('local');

        $this->configureS3('https://pub-example.r2.dev');
        // Public bucket configured but no private bucket: fail
        // closed instead of writing reports to the public bucket
        // (audit 2026-12-30 #3).
        try {
            ObjectStorage::privateDisk();
            $this->fail('privateDisk must throw when AWS_PRIVATE_BUCKET is unset');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('AWS_PRIVATE_BUCKET', $e->getMessage());
        }

        // Same bucket name as public is not private.
        config([
            'filesystems.disks.s3_private.key' => 'test-key',
            'filesystems.disks.s3_private.secret' => 'test-secret',
            'filesystems.disks.s3_private.bucket' => 'eventiq',
            'filesystems.disks.s3_private.endpoint' => config('filesystems.disks.s3.endpoint'),
        ]);
        $this->assertFalse(ObjectStorage::privateConfigured());

        config(['filesystems.disks.s3_private.bucket' => 'eventiq-private']);
        $this->assertTrue(ObjectStorage::privateConfigured());
        ObjectStorage::privateDisk()->put('compliance-reports/x.csv', 'a,b');
        Storage::disk('s3_private')->assertExists('compliance-reports/x.csv');
        Storage::disk('s3')->assertMissing('compliance-reports/x.csv');

        // No object storage at all: local dev path.
        config([
            'filesystems.disks.s3.bucket' => null,
            'filesystems.disks.s3_private.bucket' => null,
        ]);
        ObjectStorage::privateDisk()->put('compliance-reports/y.csv', 'a,b');
        Storage::disk('local')->assertExists('compliance-reports/y.csv');
    }

    public function test_render_blueprint_pins_safety_and_durability(): void
    {
        $yaml = file_get_contents(base_path('../render.yaml'));
        $this->assertNotFalse($yaml);

        // Encrypted sessions + Lagos schedule + payouts not auto-dispatching,
        // on api, worker and scheduler alike.
        $this->assertSame(3, substr_count($yaml, "key: SESSION_ENCRYPT\n        value: \"true\""));
        $this->assertSame(3, substr_count($yaml, 'value: Africa/Lagos'));
        $this->assertSame(3, substr_count($yaml, "key: PAYOUTS_AUTO_DISPATCH\n        value: \"false\""));
        $this->assertSame(3, substr_count($yaml, 'key: AWS_USE_PATH_STYLE_ENDPOINT'));

        // Queue-holding Redis must be a paid (persistent) plan.
        $this->assertStringContainsString("name: eventiq-redis", $yaml);
        $this->assertStringNotContainsString('plan: free', $yaml);

        // Worker + scheduler exist in blueprint with paid plans and
        // the full queue list.
        $this->assertStringContainsString('name: eventiq-worker', $yaml);
        $this->assertStringContainsString('--queue=default,webhooks,compliance', $yaml);
        $this->assertStringContainsString('name: eventiq-scheduler', $yaml);
        $this->assertStringContainsString('Strict-Transport-Security', $yaml);
    }
}

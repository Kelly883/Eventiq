<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use App\Services\VirusScanning\VirusScanner;
use Illuminate\Filesystem\FilesystemAdapter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Storage;
use Mockery;
use Tests\TestCase;

/**
 * Prod 2026-12-28: banner uploads for events 13-18 could not complete.
 * Root causes pinned here:
 *  1. The Docker image ships the clamscan binary, so VirusScanner
 *     auto-selected ClamAV even with CLAMAV_ENABLED=false (the
 *     documented prod default; entrypoint only starts clamd/freshclam
 *     when enabled). Without signatures clamscan exits 2, the result
 *     is "unavailable", and the controller fail-closed 503s every
 *     upload. Locally/CI there is no binary, so tests passed.
 *  2. resolveDisk() chose S3 with only key+bucket set (no secret),
 *     and $disk->put()'s result was ignored on throw=false disks:
 *     a failed write still updated banner_image_url to a dead URL.
 */
class BannerUploadProdFixTest extends TestCase
{
    use RefreshDatabase;

    private User $user;
    private Organizer $organizer;
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        $this->user = User::factory()->create(['role' => 'organizer']);
        $this->organizer = Organizer::factory()->create(['user_id' => $this->user->id]);
        $this->token = $this->user->createToken('test-token')->plainTextToken;
    }

    protected function tearDown(): void
    {
        Mockery::close();
        parent::tearDown();
    }

    /** Fake clamscan: --version OK, any scan errors (no signatures). */
    private function fakeClamscanPath(): string
    {
        $path = tempnam(sys_get_temp_dir(), 'clamscan-');
        file_put_contents($path, "#!/bin/sh\nif [ \"\$1\" = \"--version\" ]; then echo 'ClamAV 1.0'; exit 0; fi\necho 'ERROR: No supported database files found'; exit 2\n");
        chmod($path, 0755);

        return $path;
    }

    public function test_disabled_clamav_with_binary_present_uses_basic_scanner(): void
    {
        config([
            'services.clamav.enabled' => false,
            'services.clamav.path' => $this->fakeClamscanPath(),
            'services.virustotal.api_key' => null,
        ]);

        $result = (new VirusScanner())->scan(UploadedFile::fake()->image('banner.jpg', 800, 600));

        $this->assertTrue($result->isClean, 'disabled ClamAV must not block uploads: ' . ($result->rawOutput ?? ''));
        $this->assertNotSame('unavailable', $result->scannerEngine);
    }

    public function test_enabled_but_broken_clamav_still_fails_closed(): void
    {
        config([
            'services.clamav.enabled' => true,
            'services.clamav.path' => $this->fakeClamscanPath(),
            'services.virustotal.api_key' => null,
        ]);

        $result = (new VirusScanner())->scan(UploadedFile::fake()->image('banner.jpg', 800, 600));

        // unavailable() carries isClean=true; the controller fail-closes
        // on scannerEngine === 'unavailable'.
        $this->assertSame('unavailable', $result->scannerEngine);
    }

    public function test_upload_succeeds_with_clamav_binary_present_but_disabled(): void
    {
        Storage::fake('public');
        config([
            'services.clamav.enabled' => false,
            'services.clamav.path' => $this->fakeClamscanPath(),
            'services.virustotal.api_key' => null,
        ]);
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628),
            ]);

        $response->assertStatus(200);
        $this->assertNotNull($event->refresh()->banner_image_url);
        $this->assertStringContainsString('/api/events/' . $event->id . '/banner?v=', $event->refresh()->banner_image_url);
        $this->assertDatabaseHas('event_banners', ['event_id' => $event->id]);
    }

    public function test_partial_s3_config_without_secret_falls_back_to_db_storage(): void
    {
        Storage::fake('public');
        Storage::fake('s3');
        config([
            'filesystems.disks.s3.key' => 'some-key',
            'filesystems.disks.s3.secret' => null,
            'filesystems.disks.s3.bucket' => 'eventiq',
        ]);
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628),
            ]);

        $response->assertStatus(200);
        $this->assertEmpty(Storage::disk('public')->allFiles('events'), 'ephemeral public disk must not be used');
        $this->assertDatabaseHas('event_banners', ['event_id' => $event->id]);
        $this->assertEmpty(Storage::disk('s3')->allFiles('events'), 'partial S3 config must not be chosen');
    }

    public function test_failed_s3_put_falls_back_to_db_storage(): void
    {
        $disk = Mockery::mock(FilesystemAdapter::class);
        $disk->shouldReceive('put')->andReturn(false);
        $disk->shouldReceive('exists')->andReturn(false);
        $disk->shouldReceive('delete')->andReturn(true);
        $disk->shouldReceive('getConfig')->andReturn(['driver' => 's3']);
        Storage::set('public', $disk);
        config([
            'filesystems.disks.s3.key' => 'key',
            'filesystems.disks.s3.secret' => 'secret',
            'filesystems.disks.s3.bucket' => 'eventiq',
        ]);
        Storage::set('s3', $disk);

        $oldUrl = 'https://eventiq-qvh2.onrender.com/storage/events/1/banner_old.jpg';
        $event = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'status' => 'published',
            'banner_image_url' => $oldUrl,
        ]);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628),
            ]);

        $response->assertStatus(200);
        $this->assertStringContainsString('/api/events/' . $event->id . '/banner?v=', $event->refresh()->banner_image_url);
        $this->assertDatabaseHas('event_banners', ['event_id' => $event->id]);
    }

    public function test_db_banner_is_served_publicly_and_hidden_for_drafts(): void
    {
        config(['filesystems.disks.s3.key' => null, 'filesystems.disks.s3.secret' => null, 'filesystems.disks.s3.bucket' => null]);
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published', 'is_public' => true]);
        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", ['banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628)])
            ->assertStatus(200);

        $served = $this->get("/api/events/{$event->id}/banner");
        $served->assertStatus(200);
        $this->assertSame('image/jpeg', $served->headers->get('Content-Type'));
        $this->assertNotEmpty($served->getContent());

        $event->update(['status' => 'draft']);
        $this->get("/api/events/{$event->id}/banner")->assertStatus(404);
    }

    public function test_upload_banner_path_has_no_explicit_transaction_or_lock(): void
    {
        $source = file_get_contents(app_path('Http/Controllers/Organizer/EventController.php'));
        $start = strpos($source, 'function uploadBanner');
        $end = strpos($source, 'function resolveOrganizer');
        $this->assertNotFalse($start);
        $this->assertNotFalse($end);
        $body = substr($source, $start, $end - $start);

        $this->assertStringNotContainsString('DB::transaction', $body);
        $this->assertStringNotContainsString('lockForUpdate', $body);
        $this->assertStringNotContainsString('SET LOCAL', $body);
    }

    public function test_bulk_banner_uploads_beyond_five_per_minute_succeed(): void
    {
        // Events 13-18 re-upload 2026-12-28: first succeeded, rest
        // failed — organizer-banner was 5/min and failed attempts count.
        config(['filesystems.disks.s3.key' => null, 'filesystems.disks.s3.secret' => null, 'filesystems.disks.s3.bucket' => null]);
        foreach (range(1, 6) as $i) {
            $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);
            $this->withHeader('Authorization', 'Bearer ' . $this->token)
                ->post("/api/organizer/events/{$event->id}/upload-banner", [
                    'banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628),
                ])->assertStatus(200);
            $this->assertDatabaseHas('event_banners', ['event_id' => $event->id]);
        }
    }

    public function test_s3_url_on_app_host_falls_back_to_db_storage(): void
    {
        // Prod AWS_URL pointed at the app's own /storage: candidate
        // URL persisted to ephemeral disk instead of durable DB.
        $disk = Mockery::mock(FilesystemAdapter::class);
        $disk->shouldReceive('put')->andReturn(true);
        $disk->shouldReceive('url')->andReturn(config('app.url') . '/storage/events/1/banner_x.jpg');
        $disk->shouldReceive('delete')->andReturn(true);
        $disk->shouldReceive('getConfig')->andReturn(['driver' => 's3']);
        Storage::set('s3', $disk);
        Storage::fake('public');
        config([
            'filesystems.disks.s3.key' => 'key',
            'filesystems.disks.s3.secret' => 'secret',
            'filesystems.disks.s3.bucket' => 'eventiq',
        ]);
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);

        $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628),
            ])->assertStatus(200);

        $this->assertStringContainsString('/api/events/' . $event->id . '/banner?v=', $event->refresh()->banner_image_url);
        $this->assertDatabaseHas('event_banners', ['event_id' => $event->id]);
    }

    public function test_throwing_s3_put_falls_back_to_db_storage(): void
    {
        // throw=false only turns UnableToWriteFile into false;
        // connection/config errors still throw out of put(). That
        // must fall back to DB storage like a false return, not 500.
        $disk = Mockery::mock(FilesystemAdapter::class);
        $disk->shouldReceive('put')->andThrow(new \RuntimeException('S3 connection refused'));
        $disk->shouldReceive('delete')->andReturn(true);
        $disk->shouldReceive('getConfig')->andReturn(['driver' => 's3']);
        Storage::set('s3', $disk);
        Storage::fake('public');
        config([
            'filesystems.disks.s3.key' => 'key',
            'filesystems.disks.s3.secret' => 'secret',
            'filesystems.disks.s3.bucket' => 'eventiq',
        ]);
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628),
            ]);

        $response->assertStatus(200);
        $this->assertStringContainsString('/api/events/' . $event->id . '/banner?v=', $event->refresh()->banner_image_url);
        $this->assertDatabaseHas('event_banners', ['event_id' => $event->id]);
    }

    public function test_s3_configured_but_disk_not_s3_skips_ephemeral_write(): void
    {
        // Prod shape: AWS_* set but the S3 Flysystem adapter is not
        // installed, so resolveDisk() returns the ephemeral public
        // disk. The upload must go straight to DB storage without
        // writing (and possibly failing on) the public disk first.
        Storage::fake('public');
        config([
            'filesystems.disks.s3.key' => 'key',
            'filesystems.disks.s3.secret' => 'secret',
            'filesystems.disks.s3.bucket' => 'eventiq',
            'filesystems.disks.s3.url' => 'https://eventiq-qvh2.onrender.com/storage',
            'app.url' => 'https://eventiq-qvh2.onrender.com',
        ]);
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628),
            ]);

        $response->assertStatus(200);
        $this->assertStringContainsString('/api/events/' . $event->id . '/banner?v=', $event->refresh()->banner_image_url);
        $this->assertDatabaseHas('event_banners', ['event_id' => $event->id]);
        $this->assertEmpty(Storage::disk('public')->allFiles('events'), 'ephemeral public disk must not be written');
    }

    public function test_virustotal_rate_limit_returns_429_with_retry_after_and_stores_nothing(): void
    {
        // Bulk re-upload 2027-01-02: event 15 succeeded, the rest
        // failed. A VirusTotal free-tier quota (a few calls/min;
        // one unknown banner costs report + upload + polls) 429s
        // mid-batch. That must surface as 429 + Retry-After so the
        // frontend waits and retries — not a generic 503 failure —
        // while still storing nothing unscanned (fail-closed).
        config(['services.virustotal.api_key' => 'test-key']);
        Http::fake([
            'www.virustotal.com/*' => Http::response([], 429, ['Retry-After' => '42']),
        ]);
        $event = Event::factory()->create(['organizer_id' => $this->organizer->id, 'status' => 'published']);

        $response = $this->withHeader('Authorization', 'Bearer ' . $this->token)
            ->post("/api/organizer/events/{$event->id}/upload-banner", [
                'banner' => UploadedFile::fake()->image('banner.jpg', 1200, 628),
            ]);

        $response->assertStatus(429);
        $response->assertHeader('Retry-After', '42');
        $response->assertJsonPath('retry_after', 42);
        $this->assertDatabaseMissing('event_banners', ['event_id' => $event->id]);
    }

    public function test_cors_exposes_retry_after_to_the_frontend(): void
    {
        // Cross-origin JS cannot read Retry-After unless CORS
        // exposes it; without this the frontend retry guessed a
        // 10s wait and re-hit the limit.
        $this->assertContains('Retry-After', config('cors.exposed_headers'));
    }
}

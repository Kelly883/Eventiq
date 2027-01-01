<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use App\Support\BannerUrl;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Homepage event images not displayed (2026-12-30): events 15-18
 * carried banner_image_url on the app host under /storage/... —
 * Render's ephemeral disk — so every card image 404'd after
 * redeploy, and event 14 had no banner at all. Only event 13
 * (DB-served /api/events/13/banner) displayed. Dead legacy URLs
 * must normalize to null so clients render the branded
 * placeholder; durable URLs pass through untouched.
 */
class HomepageBannerImages20261230Test extends TestCase
{
    use RefreshDatabase;

    public function test_dead_app_host_storage_banner_normalizes_to_null(): void
    {
        Storage::fake('public');
        config(['app.url' => 'https://eventiq-qvh2.onrender.com']);

        $this->assertNull(BannerUrl::publicUrl(
            'https://eventiq-qvh2.onrender.com/storage/events/15/banner_1798485647_luXsHJ.jpg'
        ));
        $this->assertNull(BannerUrl::publicUrl(null));
        $this->assertNull(BannerUrl::publicUrl(''));
    }

    public function test_existing_public_disk_banner_is_kept(): void
    {
        Storage::fake('public');
        Storage::disk('public')->put('events/15/banner_x.jpg', 'bytes');
        config(['app.url' => 'https://eventiq-qvh2.onrender.com']);

        $url = 'https://eventiq-qvh2.onrender.com/storage/events/15/banner_x.jpg';
        $this->assertSame($url, BannerUrl::publicUrl($url));
    }

    public function test_durable_banner_urls_pass_through(): void
    {
        Storage::fake('public');
        config(['app.url' => 'https://eventiq-qvh2.onrender.com']);

        $db = 'https://eventiq-qvh2.onrender.com/api/events/13/banner?v=5c05c3095689';
        $r2 = 'https://pub-9add76809ff64170999e1897955ebe15.r2.dev/events/15/banner_x.jpg';
        $this->assertSame($db, BannerUrl::publicUrl($db));
        $this->assertSame($r2, BannerUrl::publicUrl($r2));
    }

    public function test_homepage_payload_hides_dead_banner_and_keeps_live_one(): void
    {
        Storage::fake('public');
        config(['app.url' => 'https://eventiq-qvh2.onrender.com']);
        $user = User::factory()->create(['role' => 'organizer']);
        $organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $live = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(5), 'end_datetime' => now()->addDays(5)->addHours(3),
            'banner_image_url' => 'https://eventiq-qvh2.onrender.com/api/events/13/banner?v=abc',
        ]);
        $dead = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(6), 'end_datetime' => now()->addDays(6)->addHours(3),
            'banner_image_url' => 'https://eventiq-qvh2.onrender.com/storage/events/15/banner_dead.jpg',
        ]);

        // Accessor hides the dead URL; raw value remains for cleanup.
        $this->assertNull($dead->refresh()->banner_image_url);
        $this->assertSame(
            'https://eventiq-qvh2.onrender.com/storage/events/15/banner_dead.jpg',
            $dead->getRawOriginal('banner_image_url')
        );

        $response = $this->getJson('/api/homepage')->assertOk();
        $byId = collect($response->json('data.upcoming'))->keyBy('id');
        $this->assertSame(
            'https://eventiq-qvh2.onrender.com/api/events/13/banner?v=abc',
            $byId[$live->id]['banner_image_url']
        );
        $this->assertNull($byId[$dead->id]['banner_image_url']);
        $this->assertNull($byId[$dead->id]['image_url']);
    }
}

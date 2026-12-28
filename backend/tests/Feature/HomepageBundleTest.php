<?php
namespace Tests\Feature;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
class HomepageBundleTest extends TestCase
{
    use RefreshDatabase;
    public function test_homepage_bundle_returns_trending_upcoming_categories_and_cache_header(): void
    {
        $role = Role::firstOrCreate(['name' => 'organizer']);
        $user = User::factory()->create(['role_id' => $role->id]);
        $organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $published = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'title' => 'Bundle Night', 'category' => 'music',
            'start_datetime' => now()->addDays(5), 'end_datetime' => now()->addDays(5)->addHours(3),
        ]);
        Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'draft',
            'title' => 'Hidden Draft', 'category' => 'music',
            'start_datetime' => now()->addDays(6), 'end_datetime' => now()->addDays(6)->addHours(3),
        ]);
        $response = $this->getJson('/api/homepage');
        $response->assertOk()->assertHeader('Cache-Control', 'max-age=60, public, stale-while-revalidate=300');
        $data = $response->json('data');
        $this->assertSame($published->id, $data['upcoming'][0]['id']);
        $this->assertArrayHasKey('trending', $data);
        $this->assertArrayHasKey('categories', $data);
        $titles = array_column($data['upcoming'], 'title');
        $this->assertNotContains('Hidden Draft', $titles);
    }
}

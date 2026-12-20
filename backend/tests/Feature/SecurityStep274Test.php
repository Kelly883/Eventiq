<?php
namespace Tests\Feature;
use App\Models\Event;
use App\Models\Organizer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Tests\TestCase;
/** PRD 274: discovery endpoint lockdown gaps. */
class SecurityStep274Test extends TestCase
{
    use RefreshDatabase;
    private Organizer $organizer;
    protected function setUp(): void
    {
        parent::setUp();
        $this->organizer = Organizer::factory()->create(['isPublic'=>true,'verificationStatus'=>'verified']);
    }
    private function pub(array $over=[]): Event
    {
        return Event::factory()->create(array_merge([
            'organizer_id'=>$this->organizer->id,'status'=>'published','is_public'=>true,
            'start_datetime'=>now()->addDays(3),'end_datetime'=>now()->addDays(3)->addHours(2),
            'category'=>'music','venue_name'=>'Grand Hall',
        ],$over));
    }
    public function test_prd_vocabulary_thisweek_thismonth_relevance_accepted(): void
    {
        $this->pub();
        $this->getJson('/api/events/public/list?dateRange=thisWeek')->assertOk();
        $this->getJson('/api/events/public/list?dateRange=thisMonth')->assertOk();
        $this->getJson('/api/events/public/list?sortBy=relevance&sortOrder=desc')->assertOk();
        $this->getJson('/api/events/public/category/music?sortBy=relevance')->assertOk();
        $this->getJson('/api/events/public/list?dateRange=bogus')->assertStatus(422);
        $this->getJson('/api/events/public/list?sortBy=bogus')->assertStatus(422);
    }
    public function test_filters_cached_one_hour_with_cache_control(): void
    {
        $this->pub();
        $first = $this->getJson('/api/events/public/filters')->assertOk();
        $this->assertStringContainsString('max-age=3600', (string)$first->headers->get('Cache-Control'));
        // Cached: a new category does not appear until TTL/forget.
        $this->pub(['category'=>'theatre','title'=>'Play']);
        $second = $this->getJson('/api/events/public/filters')->assertOk();
        $cats = collect($second->json('data.categories'))->pluck('slug')->all();
        $this->assertNotContains('theatre', $cats);
        Cache::forget('public_event_filters_v1');
        $third = $this->getJson('/api/events/public/filters')->assertOk();
        $this->assertContains('theatre', collect($third->json('data.categories'))->pluck('slug')->all());
    }
    public function test_location_wildcards_are_literal(): void
    {
        $this->pub();
        // '%' must not match everything.
        $res = $this->getJson('/api/events/public/list?location='.urlencode('%'))->assertOk();
        $this->assertSame(0, $res->json('meta.total'));
        $res2 = $this->getJson('/api/events/public/list?location=Grand')->assertOk();
        $this->assertSame(1, $res2->json('meta.total'));
    }
    public function test_canonical_list_search_bounds_and_aliases(): void
    {
        $this->pub();
        $this->getJson('/api/events?search=a')->assertStatus(400);
        $this->getJson('/api/events?search='.str_repeat('a',101))->assertStatus(400);
        $this->getJson('/api/events?dateRange=thisWeek&sortBy=relevance')->assertOk();
        $this->getJson('/api/events?priceMin=-5')->assertStatus(422);
        // Draft detail is 404, never 403.
        $draft = $this->pub(['status'=>'draft']);
        $this->getJson("/api/events/public/{$draft->id}")->assertNotFound();
        $this->getJson("/api/events/{$draft->id}")->assertNotFound();
    }
}

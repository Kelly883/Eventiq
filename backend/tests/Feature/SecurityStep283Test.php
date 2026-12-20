<?php
namespace Tests\Feature;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 283: organizer dashboard security. Validation deviation: 422. */
class SecurityStep283Test extends TestCase
{
    use RefreshDatabase;
    private User $owner; private User $other; private Event $event; private Event $foreign;
    protected function setUp(): void
    {
        parent::setUp();
        $this->owner = User::factory()->create(['role'=>'organizer','status'=>'active']);
        $org = Organizer::factory()->create(['user_id'=>$this->owner->id]);
        $this->other = User::factory()->create(['role'=>'organizer','status'=>'active']);
        $org2 = Organizer::factory()->create(['user_id'=>$this->other->id]);
        $this->event = Event::factory()->create(['organizer_id'=>$org->id]);
        $this->foreign = Event::factory()->create(['organizer_id'=>$org2->id]);
    }
    public function test_auth_and_role(): void
    {
        $eps=['/api/organizer/dashboard/overview','/api/organizer/dashboard/events',
            "/api/organizer/dashboard/events/{$this->event->id}",'/api/organizer/dashboard/activity-feed',
            '/api/organizer/dashboard/preferences'];
        foreach ($eps as $ep) { $this->getJson($ep)->assertUnauthorized(); }
        $this->patchJson('/api/organizer/dashboard/preferences',[])->assertUnauthorized();
        $attendee=User::factory()->create(['role'=>'attendee','status'=>'active']);
        foreach ($eps as $ep) { $this->actingAs($attendee,'sanctum')->getJson($ep)->assertForbidden(); }
        $this->actingAs($attendee,'sanctum')->patchJson('/api/organizer/dashboard/preferences',['showActivityFeed'=>true])->assertForbidden();
        // Organizer role without an organizer profile: still 403.
        $noProfile=User::factory()->create(['role'=>'organizer','status'=>'active']);
        $this->actingAs($noProfile,'sanctum')->getJson($eps[0])->assertForbidden();
    }
    public function test_ownership_scoping_and_validation(): void
    {
        $u=$this->actingAs($this->owner,'sanctum');
        $resp=$u->getJson('/api/organizer/dashboard/events')->assertOk();
        $ids=collect($resp->json('events'))->pluck('id')->map(fn($i)=>(int)$i)->all();
        $this->assertContains($this->event->id,$ids);
        $this->assertNotContains($this->foreign->id,$ids);
        $u->getJson("/api/organizer/dashboard/events/{$this->foreign->id}")->assertNotFound();
        $u->getJson('/api/organizer/dashboard/overview?dateRange=banana')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/overview?eventFilter=banana')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/events?limit=0')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/events?limit=101')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/events?offset=-1')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/events?sortBy=banana')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/events?dateRange=banana')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/events?eventFilter=banana')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/activity-feed?limit=101')->assertStatus(422);
        $u->getJson('/api/organizer/dashboard/activity-feed?offset=-1')->assertStatus(422);
    }
    public function test_preferences_own_only_and_unknown_fields_rejected(): void
    {
        $u=$this->actingAs($this->owner,'sanctum');
        $u->patchJson('/api/organizer/dashboard/preferences',['showActivityFeed'=>false])->assertOk();
        $u->patchJson('/api/organizer/dashboard/preferences',['isAdmin'=>true])->assertStatus(422);
        $u->patchJson('/api/organizer/dashboard/preferences',['organizer_id'=>999])->assertStatus(422);
        $u->patchJson('/api/organizer/dashboard/preferences',['expandedEventId'=>$this->foreign->id])->assertStatus(422);
        // Other organizer's preferences are independent.
        $resp=$this->actingAs($this->other,'sanctum')->getJson('/api/organizer/dashboard/preferences')->assertOk();
        $prefs=$resp->json('preferences');
        $this->assertTrue((bool)($prefs['showActivityFeed'] ?? $prefs['show_activity_feed'] ?? true));
    }
    public function test_rate_limits(): void
    {
        $u=$this->actingAs($this->owner,'sanctum');
        for($i=0;$i<20;$i++){ $u->getJson('/api/organizer/dashboard/overview')->assertOk(); }
        $u->getJson('/api/organizer/dashboard/overview')->assertStatus(429);
    }
    public function test_preferences_write_rate_limit(): void
    {
        $u=$this->actingAs($this->owner,'sanctum');
        for($i=0;$i<10;$i++){ $u->patchJson('/api/organizer/dashboard/preferences',['showActivityFeed'=>true])->assertOk(); }
        $u->patchJson('/api/organizer/dashboard/preferences',['showActivityFeed'=>true])->assertStatus(429);
    }
}

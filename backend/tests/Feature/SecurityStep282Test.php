<?php
namespace Tests\Feature;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;
/** PRD 282: secure analytics. Deviations: bigint ids (invalid -> 404), validation 422. */
class SecurityStep282Test extends TestCase
{
    use RefreshDatabase;
    private User $owner; private User $other; private Event $event;
    protected function setUp(): void
    {
        parent::setUp();
        $this->owner = User::factory()->create(['role'=>'organizer','status'=>'active']);
        $org = Organizer::factory()->create(['user_id'=>$this->owner->id]);
        $this->other = User::factory()->create(['role'=>'organizer','status'=>'active']);
        Organizer::factory()->create(['user_id'=>$this->other->id]);
        $this->event = Event::factory()->create(['organizer_id'=>$org->id]);
    }
    public function test_auth_ownership_existence_validation(): void
    {
        $base="/api/organizer/events/{$this->event->id}/analytics";
        foreach (['summary','sales-velocity','detailed','export'] as $ep) {
            $this->getJson("$base/$ep")->assertUnauthorized();
        }
        $this->getJson('/api/organizer/analytics/comparison')->assertUnauthorized();
        $this->getJson('/api/organizer/analytics/events-list')->assertUnauthorized();
        $this->getJson('/api/organizer/analytics/compare-events')->assertUnauthorized();
        foreach (['summary','sales-velocity','detailed','export'] as $ep) {
            $this->actingAs($this->other,'sanctum')->getJson("$base/$ep")->assertForbidden();
            $this->actingAs($this->owner,'sanctum')->getJson("/api/organizer/events/999999/analytics/$ep")->assertNotFound();
        }
        $u=$this->actingAs($this->owner,'sanctum');
        $u->getJson('/api/organizer/events/not-an-id/analytics/summary')->assertNotFound();
        $u->getJson("$base/summary?startDate=not-a-date")->assertStatus(422);
        $u->getJson("$base/summary?interval=fortnight")->assertStatus(422);
        $u->getJson("$base/sales-velocity?granularity=fortnight")->assertStatus(422);
        $u->getJson("$base/sales-velocity?granularity=hour")->assertOk();
        // Detailed payload must never carry buyer emails.
        $resp=$u->getJson("$base/detailed")->assertOk();
        $this->assertStringNotContainsString('@', $resp->getContent());
    }
    public function test_comparison_and_events_list_scoped_and_audited(): void
    {
        $u=$this->actingAs($this->owner,'sanctum');
        $u->getJson("/api/organizer/events/{$this->event->id}/analytics/summary")->assertOk();
        $this->assertTrue(DB::table('audit_logs')->where('user_id',$this->owner->id)
            ->where('action','analytics.viewed')->where('target_id',(string)$this->event->id)->exists(),
            'analytics access not audit-logged');
        // Comparison requesting another organizer's event excludes it.
        $otherOrg=Organizer::where('user_id',$this->other->id)->firstOrFail();
        $foreign=Event::factory()->create(['organizer_id'=>$otherOrg->id]);
        $resp=$u->getJson("/api/organizer/analytics/comparison?event_ids={$this->event->id},{$foreign->id}")->assertOk();
        $ids=collect($resp->json('data.events'))->pluck('event_id')->all();
        $this->assertContains($this->event->id,$ids);
        $this->assertNotContains($foreign->id,$ids);
        // PRD alias endpoints exist and are scoped the same way.
        $resp=$u->getJson('/api/organizer/analytics/events-list')->assertOk();
        $ids=collect($resp->json('data'))->pluck('id')->all();
        $this->assertContains($this->event->id,$ids);
        $this->assertNotContains($foreign->id,$ids);
        $u->getJson('/api/organizer/analytics/compare-events')->assertOk();
    }
    public function test_rate_limits(): void
    {
        $u=$this->actingAs($this->owner,'sanctum');
        for($i=0;$i<20;$i++){ $u->getJson("/api/organizer/events/{$this->event->id}/analytics/summary")->assertOk(); }
        $u->getJson("/api/organizer/events/{$this->event->id}/analytics/summary")->assertStatus(429);
    }
    public function test_comparison_rate_limit_10(): void
    {
        $u=$this->actingAs($this->owner,'sanctum');
        for($i=0;$i<10;$i++){ $u->getJson('/api/organizer/analytics/comparison')->assertOk(); }
        $u->getJson('/api/organizer/analytics/comparison')->assertStatus(429);
    }
}

<?php
namespace Tests\Feature;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;
/** PRD 281: secure pricing endpoints. Validation deviation: 422 (not PRD 400). */
class SecurityStep281Test extends TestCase
{
    use RefreshDatabase;
    private User $owner; private User $other; private Event $event; private TicketTier $tier;
    protected function setUp(): void
    {
        parent::setUp();
        $this->owner = User::factory()->create(['role'=>'organizer','status'=>'active']);
        $org = Organizer::factory()->create(['user_id'=>$this->owner->id]);
        $this->other = User::factory()->create(['role'=>'organizer','status'=>'active']);
        Organizer::factory()->create(['user_id'=>$this->other->id]);
        $this->event = Event::factory()->create(['organizer_id'=>$org->id,'status'=>'published','is_public'=>true,
            'start_datetime'=>now()->addDays(10),'end_datetime'=>now()->addDays(10)->addHours(4)]);
        $this->tier = TicketTier::factory()->create(['event_id'=>$this->event->id,'price'=>1000,'quantity'=>100,'status'=>'published','is_active'=>true]);
    }
    private function payload(array $over=[]): array
    {
        return array_merge(['window_name'=>'Early','ticket_category_id'=>$this->tier->id,
            'start_date_time'=>now()->addDay()->format('Y-m-d H:i:s'),
            'end_date_time'=>now()->addDays(2)->format('Y-m-d H:i:s'),'price'=>800],$over);
    }
    public function test_auth_ownership_existence(): void
    {
        $base="/api/organizer/events/{$this->event->id}";
        $this->getJson("$base/pricing-windows")->assertUnauthorized();
        $this->postJson("$base/pricing-windows",$this->payload())->assertUnauthorized();
        $this->patchJson("$base/pricing-windows/1",$this->payload())->assertNotFound(); // whereUuid guard (CI #763)
        $this->deleteJson("$base/pricing-windows/1")->assertNotFound();
        $this->patchJson("$base/pricing-windows/00000000-0000-4000-8000-000000000000",$this->payload())->assertUnauthorized();
        $this->getJson("$base/pricing/preview")->assertUnauthorized();
        $this->actingAs($this->other,'sanctum')->getJson("$base/pricing-windows")->assertForbidden();
        $this->actingAs($this->other,'sanctum')->postJson("$base/pricing-windows",$this->payload())->assertForbidden();
        $this->actingAs($this->other,'sanctum')->getJson("$base/pricing/preview")->assertForbidden();
        auth()->forgetGuards();
        $this->withHeader('Authorization','Bearer fake-token')->getJson("$base/pricing-windows")->assertUnauthorized();
        $this->flushHeaders();
        // Non-existent event: 404, not 403 (PRD verification).
        $this->actingAs($this->owner,'sanctum')->getJson('/api/organizer/events/999999/pricing-windows')->assertNotFound();
        $this->actingAs($this->owner,'sanctum')->postJson('/api/organizer/events/999999/pricing-windows',$this->payload())->assertNotFound();
        $this->actingAs($this->owner,'sanctum')->getJson('/api/organizer/events/999999/pricing/preview')->assertNotFound();
        $this->actingAs($this->owner,'sanctum')->patchJson('/api/organizer/events/999999/pricing-windows/1',$this->payload())->assertNotFound();
        $this->actingAs($this->owner,'sanctum')->deleteJson('/api/organizer/events/999999/pricing-windows/1')->assertNotFound();
    }
    public function test_validation_overlap_touching_and_audit(): void
    {
        $base="/api/organizer/events/{$this->event->id}/pricing-windows";
        $u=$this->actingAs($this->owner,'sanctum');
        $u->postJson($base,$this->payload(['price'=>-1]))->assertStatus(422);
        $u->postJson($base,$this->payload(['window_name'=>'']))->assertStatus(422);
        $u->postJson($base,$this->payload(['window_name'=>str_repeat('a',101)]))->assertStatus(422);
        $u->postJson($base,$this->payload(['quantity_limit'=>0]))->assertStatus(422);
        $u->postJson($base,$this->payload(['end_date_time'=>now()->addHours(12)->format('Y-m-d H:i:s')]))->assertStatus(422);
        $u->postJson($base,$this->payload(['end_date_time'=>now()->addDays(11)->format('Y-m-d H:i:s')]))->assertStatus(422);
        // Tier of another event must not be usable.
        $otherTier=TicketTier::factory()->create(['price'=>500,'quantity'=>10]);
        $u->postJson($base,$this->payload(['ticket_category_id'=>$otherTier->id]))->assertStatus(422);
        $created=$u->postJson($base,$this->payload())->assertCreated();
        $wid=$created->json('data.id');
        $u->postJson($base,$this->payload(['window_name'=>'Overlap']))->assertStatus(409);
        // Touching window (start == existing end) does not overlap.
        $u->postJson($base,$this->payload(['window_name'=>'Next',
            'start_date_time'=>now()->addDays(2)->format('Y-m-d H:i:s'),
            'end_date_time'=>now()->addDays(3)->format('Y-m-d H:i:s')]))->assertCreated();
        $this->assertTrue(DB::table('audit_logs')->where('user_id',$this->owner->id)
            ->where('target_id',(string)$wid)->exists(),'pricing create not audit-logged');
    }
    public function test_public_pricing_published_only_and_rate_limit(): void
    {
        $this->getJson("/api/events/{$this->event->id}/pricing")->assertOk();
        $this->event->update(['status'=>'draft']);
        $this->getJson("/api/events/{$this->event->id}/pricing")->assertNotFound();
        $this->getJson('/api/events/999999/pricing')->assertNotFound();
        // Organizer list: 20/min per user, 21st 429.
        $u=$this->actingAs($this->owner,'sanctum');
        for($i=0;$i<20;$i++){ $u->getJson("/api/organizer/events/{$this->event->id}/pricing-windows")->assertOk(); }
        $u->getJson("/api/organizer/events/{$this->event->id}/pricing-windows")->assertStatus(429);
    }
}

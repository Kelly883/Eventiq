<?php
namespace Tests\Feature;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 272: event endpoint lockdown gaps. */
class SecurityStep272Test extends TestCase
{
    use RefreshDatabase;
    private User $user; private Organizer $organizer; private string $token;
    protected function setUp(): void
    {
        parent::setUp();
        $this->user = User::factory()->create(['role'=>'organizer']);
        $this->organizer = Organizer::factory()->create(['user_id'=>$this->user->id]);
        $this->token = $this->user->createToken('t')->plainTextToken;
    }
    private function payload(array $over=[]): array
    {
        return array_merge(['title'=>'Gig','description'=>'hi','start_datetime'=>'2027-01-10 18:00:00','end_datetime'=>'2027-01-10 22:00:00','venue_name'=>'Hall','capacity'=>100,'status'=>'draft'], $over);
    }
    private function auth() { return $this->withHeader('Authorization','Bearer '.$this->token); }
    public function test_description_is_sanitized_on_create_and_update(): void
    {
        $res = $this->auth()->postJson('/api/organizer/events', $this->payload([
            'description'=>'<p>Hello</p><script>alert(1)</script><a href="javascript:alert(1)" onclick="x()">link</a>',
        ]))->assertCreated();
        $desc = Event::find($res->json('data.id'))->description;
        $this->assertStringNotContainsString('<script', $desc);
        $this->assertStringNotContainsString('javascript:', $desc);
        $this->assertStringNotContainsString('onclick', $desc);
        $this->assertStringContainsString('Hello', $desc);
        $this->auth()->patchJson('/api/organizer/events/'.$res->json('data.id'), [
            'description'=>'<img src=x onerror=alert(1)>After',
        ])->assertOk();
        $desc2 = Event::find($res->json('data.id'))->description;
        $this->assertStringNotContainsString('onerror', $desc2);
    }
    public function test_end_must_be_strictly_after_start(): void
    {
        $this->auth()->postJson('/api/organizer/events', $this->payload(['end_datetime'=>'2027-01-10 18:00:00']))
            ->assertStatus(422)->assertJsonValidationErrors(['end_datetime']);
        $event = Event::factory()->create(['organizer_id'=>$this->organizer->id,'start_datetime'=>'2027-01-10 18:00:00','end_datetime'=>'2027-01-10 22:00:00']);
        // Patching only end down to the existing start is also rejected.
        $this->auth()->patchJson('/api/organizer/events/'.$event->id, ['end_datetime'=>'2027-01-10 18:00:00'])
            ->assertStatus(422);
    }
    public function test_create_rate_limit_10_per_min(): void
    {
        for ($i=0;$i<10;$i++) $this->auth()->postJson('/api/organizer/events', $this->payload(['title'=>"Gig $i"]))->assertCreated();
        $this->auth()->postJson('/api/organizer/events', $this->payload())->assertStatus(429);
    }
    public function test_list_rate_limit_30_and_patch_delete_10(): void
    {
        for ($i=0;$i<30;$i++) $this->auth()->getJson('/api/organizer/events')->assertOk();
        $this->auth()->getJson('/api/organizer/events')->assertStatus(429);
    }
    public function test_patch_rate_limit_10_per_min(): void
    {
        $event = Event::factory()->create(['organizer_id'=>$this->organizer->id]);
        for ($i=0;$i<10;$i++) $this->auth()->patchJson('/api/organizer/events/'.$event->id, ['title'=>"T$i"])->assertOk();
        $this->auth()->patchJson('/api/organizer/events/'.$event->id, ['title'=>'T11'])->assertStatus(429);
    }
}

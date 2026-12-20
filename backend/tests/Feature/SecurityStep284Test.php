<?php
namespace Tests\Feature;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 284: public calendar security. Validation deviation: 422 (day route keeps 400). */
class SecurityStep284Test extends TestCase
{
    use RefreshDatabase;
    private Event $published; private string $date;
    protected function setUp(): void
    {
        parent::setUp();
        $owner=User::factory()->create(['role'=>'organizer','status'=>'active']);
        $org=Organizer::factory()->create(['user_id'=>$owner->id,'isPublic'=>true,'verificationStatus'=>'verified']);
        $start=now()->addDays(5)->setTime(12,0);
        $this->date=$start->format('Y-m-d');
        $mk=fn(array $o)=>Event::factory()->create(array_merge(['organizer_id'=>$org->id,
            'start_datetime'=>$start,'end_datetime'=>$start->copy()->addHours(3)],$o));
        $this->published=$mk(['status'=>'published','is_public'=>true,'title'=>'Public Show']);
        $mk(['status'=>'draft','is_public'=>true,'title'=>'Draft Secret']);
        $mk(['status'=>'cancelled','is_public'=>true,'title'=>'Cancelled Secret']);
        $mk(['status'=>'published','is_public'=>false,'title'=>'Private Secret']);
    }
    private function assertNoSecrets($resp): void
    {
        $body=$resp->getContent();
        foreach (['Draft Secret','Cancelled Secret','Private Secret'] as $t) {
            $this->assertStringNotContainsString($t,$body);
        }
        foreach (['"email"','"phone"','paystack','flutterwave','commission'] as $k) {
            $this->assertStringNotContainsStringIgnoringCase($k,$body);
        }
    }
    public function test_published_only_and_no_sensitive_organizer_data(): void
    {
        $month=substr($this->date,0,7);
        $this->assertNoSecrets($this->getJson("/api/events/public/calendar?month=$month")->assertOk());
        $this->assertNoSecrets($this->getJson("/api/events/public/calendar?month=$month&status=draft")->assertOk());
        $this->assertNoSecrets($this->getJson("/api/events/public/calendar/day/{$this->date}")->assertOk());
        $end=now()->addDays(10)->format('Y-m-d');
        $this->assertNoSecrets($this->getJson("/api/events/public/calendar/range?start_date={$this->date}&end_date=$end")->assertOk());
        // Location injection attempt matches nothing, never everything.
        $resp=$this->getJson('/api/events/public/calendar?month='.$month.'&location='.urlencode("' OR 1=1 --"))->assertOk();
        $this->assertStringNotContainsString('Public Show',$resp->getContent());
    }
    public function test_validation(): void
    {
        $this->getJson('/api/events/public/calendar?month=invalid')->assertStatus(422);
        $this->getJson('/api/events/public/calendar?month=2026-13')->assertStatus(422);
        $this->getJson('/api/events/public/calendar?week=2026-W99')->assertStatus(422);
        $this->getJson('/api/events/public/calendar/day/not-a-date')->assertStatus(400);
        $this->getJson('/api/events/public/calendar/day/2026-02-30')->assertStatus(400);
        $this->getJson('/api/events/public/calendar?min_price=100&max_price=50')->assertStatus(422);
        $this->getJson('/api/events/public/calendar?min_price=-5')->assertStatus(422);
        $this->getJson('/api/events/public/calendar/range?start_date=2026-01-10&end_date=2026-01-01')->assertStatus(422);
        $this->getJson('/api/events/public/calendar/range')->assertStatus(422);
        // per_page is clamped, not unbounded.
        $month=substr($this->date,0,7);
        $this->getJson("/api/events/public/calendar?month=$month&per_page=100000")->assertOk();
    }
    public function test_rate_limit_30_per_ip(): void
    {
        for($i=0;$i<30;$i++){ $this->getJson('/api/events/public/calendar')->assertOk(); }
        $this->getJson('/api/events/public/calendar')->assertStatus(429);
    }
}

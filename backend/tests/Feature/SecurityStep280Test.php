<?php
namespace Tests\Feature;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 280: ticket tier management lockdown. */
class SecurityStep280Test extends TestCase
{
    use RefreshDatabase;
    private User $owner; private User $other; private Event $event;
    protected function setUp(): void
    {
        parent::setUp();
        $this->owner = User::factory()->create(['role'=>'organizer','status'=>'active']);
        $organizer = Organizer::factory()->create(['user_id'=>$this->owner->id]);
        $this->other = User::factory()->create(['role'=>'organizer','status'=>'active']);
        Organizer::factory()->create(['user_id'=>$this->other->id]);
        $this->event = Event::factory()->create(['organizer_id'=>$organizer->id,
            'start_datetime'=>now()->addDays(10),'end_datetime'=>now()->addDays(10)->addHours(4)]);
        TicketTier::factory()->create(['event_id'=>$this->event->id,'name'=>'Regular',
            'price'=>1000,'quantity'=>100,'status'=>'published','is_active'=>true]);
    }
    private function tier(array $over = []): array
    {
        return array_merge(['name'=>'Regular','price'=>1000,'quantity'=>100],$over);
    }
    public function test_auth_ownership_and_existence(): void
    {
        $url = "/api/organizer/events/{$this->event->id}/ticketing";
        $this->patchJson($url,['ticketTiers'=>[$this->tier()]])->assertUnauthorized();
        $this->actingAs($this->other,'sanctum')
            ->patchJson($url,['ticketTiers'=>[$this->tier()]])->assertForbidden();
        $this->actingAs($this->other,'sanctum')
            ->patchJson("/api/organizer/events/{$this->event->id}",['ticketTiers'=>[$this->tier()]])
            ->assertForbidden();
        $this->actingAs($this->owner,'sanctum')
            ->patchJson('/api/organizer/events/999999/ticketing',['ticketTiers'=>[$this->tier()]])
            ->assertNotFound();
    }
    public function test_invalid_tier_rejects_whole_sync_no_partial_update(): void
    {
        $this->actingAs($this->owner,'sanctum')
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing",[
                'ticketTiers'=>[
                    $this->tier(['name'=>'Brand New','price'=>2000]),
                    $this->tier(['name'=>'Broken','price'=>-5]),
                ],
            ])->assertStatus(422);
        $this->assertDatabaseMissing('ticket_tiers',['name'=>'Brand New']);
        $this->assertSame(1, TicketTier::where('event_id',$this->event->id)->count());
    }
    public function test_camel_case_aliases_are_validated_like_snake_case(): void
    {
        // Aliases the service maps into columns must not bypass the
        // snake_case rules (negative early bird / max-per-customer,
        // garbage dates).
        $this->actingAs($this->owner,'sanctum')
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing",[
                'ticketTiers'=>[$this->tier([
                    'earlyBirdPrice'=>-50,
                    'earlyBirdEndDate'=>now()->addDays(2)->toDateTimeString(),
                ])],
            ])->assertStatus(422);
        $this->actingAs($this->owner,'sanctum')
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing",[
                'ticketTiers'=>[$this->tier(['maxPerCustomer'=>0])],
            ])->assertStatus(422);
        $this->actingAs($this->owner,'sanctum')
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing",[
                'ticketTiers'=>[$this->tier(['salesStartDate'=>'not-a-date'])],
            ])->assertStatus(422);
        // Valid camelCase early bird is honoured, not silently dropped.
        $this->actingAs($this->owner,'sanctum')
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing",[
                'ticketTiers'=>[$this->tier([
                    'earlyBirdPrice'=>500,
                    'earlyBirdEndDate'=>now()->addDays(2)->toDateTimeString(),
                    'maxPerCustomer'=>4,
                ])],
            ])->assertOk();
        $tier = TicketTier::where('event_id',$this->event->id)->firstOrFail();
        $this->assertEquals(500, (float) $tier->early_bird_price);
        $this->assertSame(4, (int) $tier->max_per_customer);
    }
    public function test_tier_image_url_rejects_dangerous_data_urls(): void
    {
        foreach (['data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
                  'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
                  'blob:https://example.com/1234'] as $url) {
            $this->actingAs($this->owner,'sanctum')
                ->patchJson("/api/organizer/events/{$this->event->id}/ticketing",[
                    'ticketTiers'=>[$this->tier(['tier_image_url'=>$url])],
                ])->assertStatus(422);
        }
    }
}

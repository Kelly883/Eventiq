<?php
namespace Tests\Feature;
use App\Features\Inventory\Models\TicketInventory;
use App\Features\Pricing\Models\PricingWindow;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 273: inventory endpoint lockdown gaps. */
class SecurityStep273Test extends TestCase
{
    use RefreshDatabase;
    private Event $event; private TicketTier $tier; private string $token;
    protected function setUp(): void
    {
        parent::setUp();
        $user = User::factory()->create(['role'=>'organizer']);
        $organizer = Organizer::factory()->create(['user_id'=>$user->id]);
        $this->token = $user->createToken('t')->plainTextToken;
        $this->event = Event::factory()->create(['organizer_id'=>$organizer->id,'capacity'=>500]);
        $this->tier = TicketTier::factory()->create(['event_id'=>$this->event->id,'quantity'=>100]);
        TicketInventory::factory()->create(['event_id'=>$this->event->id,'ticket_tier_id'=>$this->tier->id,'total_allocated'=>100,'total_sold'=>0]);
    }
    private function auth() { return $this->withHeader('Authorization','Bearer '.$this->token); }
    public function test_pricing_window_cannot_exceed_tier_allocation_409(): void
    {
        $window = PricingWindow::factory()->create(['event_id'=>$this->event->id,'ticket_category_id'=>$this->tier->id,'quantity_limit'=>50,'quantity_sold'=>0]);
        $this->auth()->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust",
            ['tierIdOrWindowId'=>(string)$window->id,'newQuantity'=>150])->assertStatus(409);
        $this->assertSame(50, (int)$window->fresh()->quantity_limit);
        // Within allocation still works.
        $this->auth()->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust",
            ['tierIdOrWindowId'=>(string)$window->id,'newQuantity'=>100])->assertOk();
    }
    public function test_invalid_tier_or_window_id_shape_is_400(): void
    {
        $this->auth()->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust",
            ['tierIdOrWindowId'=>'not-an-id!!','newQuantity'=>10])->assertStatus(400);
        // Well-formed but unknown UUID stays 404 (anti-enumeration shape).
        $this->auth()->patchJson("/api/organizer/events/{$this->event->id}/inventory/adjust",
            ['tierIdOrWindowId'=>'123e4567-e89b-12d3-a456-426614174000','newQuantity'=>10])->assertStatus(404);
    }
    public function test_export_rate_limit_20_per_min(): void
    {
        for ($i=0;$i<20;$i++) $this->auth()->getJson("/api/organizer/events/{$this->event->id}/inventory/export")->assertOk();
        $this->auth()->getJson("/api/organizer/events/{$this->event->id}/inventory/export")->assertStatus(429);
    }
}

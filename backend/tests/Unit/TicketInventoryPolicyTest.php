<?php

namespace Tests\Unit;

use App\Features\Inventory\Models\TicketInventory;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Gate;
use Tests\TestCase;

/**
 * Step 7 scaffold hardening: TicketInventoryPolicy was an empty stub
 * (every ability implicitly denied) and was not registered. It now
 * delegates to EventPolicy and is mapped in AuthServiceProvider.
 */
class TicketInventoryPolicyTest extends TestCase
{
    use RefreshDatabase;

    private User $owner;
    private User $otherOrganizer;
    private Event $event;
    private TicketInventory $inventory;

    protected function setUp(): void
    {
        parent::setUp();

        $this->owner = User::factory()->create(['role' => 'organizer']);
        $organizer = Organizer::factory()->create(['user_id' => $this->owner->id]);

        $this->otherOrganizer = User::factory()->create(['role' => 'organizer']);
        Organizer::factory()->create(['user_id' => $this->otherOrganizer->id]);

        $this->event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'capacity' => 500,
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $this->event->id,
            'quantity' => 100,
        ]);
        $this->inventory = TicketInventory::factory()->create([
            'event_id' => $this->event->id,
            'ticket_tier_id' => $tier->id,
            'total_allocated' => 100,
            'total_sold' => 10,
        ]);
    }

    public function test_owner_can_view_and_update_inventory(): void
    {
        $this->assertTrue(Gate::forUser($this->owner)->allows('view', $this->inventory));
        $this->assertTrue(Gate::forUser($this->owner)->allows('update', $this->inventory));
        $this->assertTrue(Gate::forUser($this->owner)->allows('viewAny', TicketInventory::class));
        $this->assertTrue(Gate::forUser($this->owner)->allows('create', [TicketInventory::class, $this->event]));
    }

    public function test_other_organizer_cannot_view_or_update_inventory(): void
    {
        $this->assertFalse(Gate::forUser($this->otherOrganizer)->allows('view', $this->inventory));
        $this->assertFalse(Gate::forUser($this->otherOrganizer)->allows('update', $this->inventory));
        $this->assertFalse(Gate::forUser($this->otherOrganizer)->allows('create', [TicketInventory::class, $this->event]));
    }

    public function test_inventory_cannot_be_deleted(): void
    {
        // Derived rows + immutable adjustment audit trail: no delete path.
        $this->assertFalse(Gate::forUser($this->owner)->allows('delete', $this->inventory));
        $this->assertFalse(Gate::forUser($this->owner)->allows('restore', $this->inventory));
        $this->assertFalse(Gate::forUser($this->owner)->allows('forceDelete', $this->inventory));
    }
}

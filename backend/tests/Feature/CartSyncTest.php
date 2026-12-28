<?php

namespace Tests\Feature;

use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Regression: buildCartItem sends ticketTierId/event ids as integers;
 * PUT /api/cart required string and 422'd every real sync, surfacing
 * "We could not update your cart" on mobile.
 */
class CartSyncTest extends TestCase
{
    use RefreshDatabase;

    public function test_cart_sync_accepts_integer_tier_and_event_ids(): void
    {
        $this->actingAs(User::factory()->create(), 'sanctum');

        $this->putJson('/api/cart', [
            'cart' => [[
                'id' => 'event-13-tier-7',
                'event_id' => 13,
                'eventId' => 13,
                'ticket_tier_id' => 7,
                'ticketTierId' => 7,
                'quantity' => 1,
                'unitPrice' => 10000,
                'currency' => 'NGN',
                'eventTitle' => 'Lagos Sunset Live',
                'tierName' => 'Regular',
            ]],
        ])->assertOk()->assertJsonPath('data.0.ticketTierId', 7)
            ->assertJsonPath('data.0.eventTitle', 'Lagos Sunset Live');
    }
}

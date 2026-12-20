<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

class BroadcastAuthTest extends TestCase
{
    use RefreshDatabase;

    public function test_broadcast_auth_requires_bearer_and_event_ownership(): void
    {
        config([
            'broadcasting.default' => 'pusher',
            'broadcasting.connections.pusher.key' => 'test-key',
            'broadcasting.connections.pusher.secret' => 'test-secret',
            'broadcasting.connections.pusher.app_id' => 'test-app',
        ]);
        // Channels registered at boot on the then-default (null) driver;
        // re-register on the pusher driver this test switches to.
        \Illuminate\Support\Facades\Broadcast::forgetDrivers();
        require base_path('routes/channels.php');
        foreach (['organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        $make = function (string $role): User {
            $user = User::factory()->create([
                'role' => $role,
                'role_id' => Role::where('name', $role)->value('id'),
                'status' => 'active',
                'passwordHash' => Hash::make('password123'),
            ]);
            $user->roles()->sync([Role::where('name', $role)->value('id')]);

            return $user;
        };
        $owner = $make('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id]);
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $payload = ['socket_id' => '123.456', 'channel_name' => "private-event.{$event->id}.checkin"];

        $this->postJson('/api/broadcasting/auth', $payload)->assertUnauthorized();
        $this->actingAs($make('attendee'), 'sanctum')
            ->postJson('/api/broadcasting/auth', $payload)->assertForbidden();
        $this->actingAs($owner, 'sanctum')
            ->postJson('/api/broadcasting/auth', $payload)
            ->assertOk()->assertJsonStructure(['auth']);
    }
}

<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\Permission;
use App\Models\PermissionRequest;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Steps 191-200 frontend-pages backend contracts:
 * 191 own permissions/requests, 196 inventory event capacity,
 * 199 canonical discovery filters.
 */
class Steps191To200PagesTest extends TestCase
{
    use RefreshDatabase;

    private function makeUser(string $roleName): User
    {
        $role = Role::firstOrCreate(
            ['name' => $roleName],
            ['description' => $roleName, 'isSystemRole' => true]
        );
        $user = User::factory()->create([
            'role' => $roleName, 'role_id' => $role->id, 'status' => 'active',
        ]);
        $user->roles()->syncWithoutDetaching([$role->id]);

        return $user;
    }

    // ── 191: own permissions ──────────────────────────────────────────

    public function test_my_permissions_returns_role_direct_and_role_permissions(): void
    {
        $user = $this->makeUser('organizer');
        $rolePerm = Permission::create([
            'name' => 'events.create', 'description' => 'Create events',
            'group' => 'events', 'riskLevel' => 'low',
        ]);
        $directPerm = Permission::create([
            'name' => 'analytics.view', 'description' => 'View analytics',
            'group' => 'analytics', 'riskLevel' => 'low',
        ]);
        $otherPerm = Permission::create([
            'name' => 'admin.only', 'description' => 'Nope',
            'group' => 'admin', 'riskLevel' => 'high',
        ]);
        $user->roles->first()->permissions()->syncWithoutDetaching([$rolePerm->id]);
        $user->permissions()->syncWithoutDetaching([$directPerm->id]);

        $response = $this->actingAs($user, 'sanctum')
            ->getJson('/api/users/me/permissions');

        $response->assertOk()
            ->assertJsonPath('data.roles.0', 'organizer')
            ->assertJsonPath('data.permissionCount', 2);
        $names = collect($response->json('data.permissions'))->pluck('name')->all();
        $this->assertEqualsCanonicalizing(['events.create', 'analytics.view'], $names);
        $sources = collect($response->json('data.permissions'))
            ->mapWithKeys(fn ($p) => [$p['name'] => $p['source']])->all();
        $this->assertSame('role', $sources['events.create']);
        $this->assertSame('direct', $sources['analytics.view']);
        $this->assertNotContains($otherPerm->name, $names);
    }

    public function test_my_permissions_requires_auth(): void
    {
        $this->getJson('/api/users/me/permissions')->assertStatus(401);
        $this->getJson('/api/users/me/permission-requests')->assertStatus(401);
    }

    public function test_my_permission_requests_returns_only_own_requests(): void
    {
        $user = $this->makeUser('attendee');
        $other = $this->makeUser('attendee');
        $perm = Permission::create([
            'name' => 'organizer-access', 'description' => 'Organizer access',
            'group' => 'access', 'riskLevel' => 'low',
        ]);
        PermissionRequest::create([
            'userId' => $user->id, 'permissionId' => $perm->id,
            'reason' => 'I run community events', 'status' => 'pending',
        ]);
        PermissionRequest::create([
            'userId' => $other->id, 'permissionId' => $perm->id,
            'reason' => 'Someone else', 'status' => 'approved',
        ]);

        $response = $this->actingAs($user, 'sanctum')
            ->getJson('/api/users/me/permission-requests');

        $response->assertOk()->assertJsonCount(1, 'data')
            ->assertJsonPath('data.0.permission.name', 'organizer-access')
            ->assertJsonPath('data.0.status', 'pending');
    }

    // ── 196: inventory summary exposes real event capacity ────────────

    public function test_inventory_summary_includes_event_capacity_distinct_from_allocated(): void
    {
        $user = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'capacity' => 1000,
            'status' => 'published',
        ]);
        TicketTier::factory()->create([
            'event_id' => $event->id, 'quantity' => 50, 'sold_count' => 5,
        ]);

        $this->actingAs($user, 'sanctum')
            ->getJson("/api/organizer/events/{$event->id}/inventory/summary")
            ->assertOk()
            ->assertJsonPath('totalCapacity', 50)
            ->assertJsonPath('eventCapacity', 1000);
    }

    // ── 199: canonical discovery filters ──────────────────────────────

    private function publicEvent(Organizer $organizer, array $attrs, float $price): Event
    {
        $event = Event::factory()->create(array_merge([
            'organizer_id' => $organizer->id,
            'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(3),
        ], $attrs));
        TicketTier::factory()->create([
            'event_id' => $event->id, 'price' => $price,
            'quantity' => 100, 'sold_count' => 0,
            'status' => 'published', 'is_active' => true,
        ]);

        return $event;
    }

    public function test_discovery_price_location_and_custom_date_filters_apply(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $owner->id, 'isPublic' => true,
            'verificationStatus' => 'verified',
        ]);
        $cheap = $this->publicEvent($organizer, [
            'title' => 'Cheap Lagos Gig', 'venue_name' => 'Lagos Hall',
            'venue_address' => '1 Marina, Lagos',
        ], 1000);
        $this->publicEvent($organizer, [
            'title' => 'Pricey Abuja Gala', 'venue_name' => 'Abuja Arena',
            'venue_address' => '2 Capital Way, Abuja',
        ], 50000);
        $this->publicEvent($organizer, [
            'title' => 'Far Future Lagos Gig', 'venue_name' => 'Lagos Hall',
            'venue_address' => '1 Marina, Lagos',
            'start_datetime' => now()->addDays(90),
            'end_datetime' => now()->addDays(90)->addHours(3),
        ], 1000);

        // Price + location narrow to the two Lagos gigs.
        $ids = collect($this->getJson('/api/events?max_price=5000&location=lagos')
            ->assertOk()->json('data'))->pluck('id')->all();
        $this->assertContains($cheap->id, $ids);
        $this->assertCount(2, $ids);

        // Custom range bounds start_datetime (no 422).
        $start = now()->addDays(5)->toDateString();
        $end = now()->addDays(20)->toDateString();
        $ids = collect($this->getJson(
            "/api/events?date_range=custom&start_date={$start}&end_date={$end}"
        )->assertOk()->json('data'))->pluck('id')->all();
        $this->assertCount(2, $ids);
        $this->assertContains($cheap->id, $ids);

        // Invalid combos are 422, never silently ignored.
        $this->getJson('/api/events?min_price=9000&max_price=100')->assertStatus(422);
        $this->getJson('/api/events?date_range=custom')->assertStatus(422);
        $this->getJson('/api/events?min_price=-5')->assertStatus(422);
    }
}

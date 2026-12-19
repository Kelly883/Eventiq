<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Favorite;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class FavoritesIdsPaginationTest extends TestCase
{
    use RefreshDatabase;

    private function makeUser(): User
    {
        $role = Role::firstOrCreate(['name' => 'attendee'], ['description' => 'Attendee']);
        $user = User::factory()->create(['role' => 'attendee', 'role_id' => $role->id]);
        $user->roles()->syncWithoutDetaching([$role->id]);

        return $user->fresh();
    }

    public function test_ids_returns_full_list_beyond_page_size_and_index_paginates(): void
    {
        $user = $this->makeUser();
        $events = Event::factory()->count(25)->create([
            'status' => 'published', 'is_public' => true,
            'start_datetime' => now()->addDays(3), 'end_datetime' => now()->addDays(3)->addHours(2),
        ]);
        foreach ($events as $event) {
            Favorite::create(['user_id' => $user->id, 'event_id' => $event->id]);
        }

        $ids = $this->actingAs($user, 'sanctum')->getJson('/api/favorites/ids')
            ->assertOk()->json('data.ids');
        $this->assertCount(25, $ids);
        $this->assertEqualsCanonicalizing($events->pluck('id')->all(), $ids);

        $this->actingAs($user, 'sanctum')->getJson('/api/favorites?per_page=10&page=3')
            ->assertOk()->assertJsonCount(5, 'data')
            ->assertJsonPath('meta.total', 25)
            ->assertJsonPath('meta.per_page', 10);
    }

    public function test_orphan_and_unpublished_favorites_excluded_deleted_pruned(): void
    {
        $user = $this->makeUser();
        $published = Event::factory()->create(['status' => 'published', 'is_public' => true]);
        $draft = Event::factory()->create(['status' => 'draft', 'is_public' => true]);
        $deleted = Event::factory()->create(['status' => 'published', 'is_public' => true]);
        foreach ([$published, $draft, $deleted] as $event) {
            Favorite::create(['user_id' => $user->id, 'event_id' => $event->id]);
        }
        $deleted->delete();

        $ids = $this->actingAs($user, 'sanctum')->getJson('/api/favorites/ids')
            ->assertOk()->json('data.ids');
        $this->assertSame([$published->id], $ids);

        // Deleted event's favorite pruned on read; draft's kept
        // (excluded only) so republishing restores it.
        $this->assertDatabaseMissing('favorites', ['user_id' => $user->id, 'event_id' => $deleted->id]);
        $this->assertDatabaseHas('favorites', ['user_id' => $user->id, 'event_id' => $draft->id]);

        $draft->update(['status' => 'published']);
        $ids = $this->actingAs($user, 'sanctum')->getJson('/api/favorites/ids')->json('data.ids');
        $this->assertEqualsCanonicalizing([$published->id, $draft->id], $ids);
    }

    public function test_toggle_errors_are_clear(): void
    {
        $user = $this->makeUser();
        $draft = Event::factory()->create(['status' => 'draft', 'is_public' => true]);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/favorites', ['event_id' => $draft->id])
            ->assertNotFound()->assertJsonPath('message', 'Event not found.');
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/favorites', [])
            ->assertStatus(422)->assertJsonValidationErrors('event_id');
        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/favorites/999999')
            ->assertNotFound()->assertJsonPath('message', 'Favorite not found');
    }
}

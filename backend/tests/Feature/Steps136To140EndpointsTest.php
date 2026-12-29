<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/**
 * Steps 136-140 gap regressions: validation types (422 not 500),
 * admin filter casing + missing-role 404, organizer avatar safety,
 * event-create early-bird/sales-window validation + counter job,
 * authorization-before-validation ordering, merged-tier invariants,
 * and ticketing idempotency payload binding.
 */
class Steps136To140EndpointsTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;
    private User $organizerUser;
    private Organizer $organizer;
    private User $otherUser;
    private string $token;
    private string $otherToken;
    private Event $event;
    private TicketTier $tier;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'superadmin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        $this->admin = $this->makeUser('admin');
        $this->organizerUser = $this->makeUser('organizer', ['name' => 'Ada Organizer', 'email' => 'ada-org@example.com']);
        $this->organizer = Organizer::factory()->create(['user_id' => $this->organizerUser->id]);
        $this->token = $this->organizerUser->createToken('t')->plainTextToken;
        $this->otherUser = $this->makeUser('organizer');
        Organizer::factory()->create(['user_id' => $this->otherUser->id]);
        $this->otherToken = $this->otherUser->createToken('t')->plainTextToken;
        $this->event = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $this->tier = TicketTier::factory()->create([
            'event_id' => $this->event->id, 'name' => 'Regular',
            'price' => 1000, 'quantity' => 100,
        ]);
    }

    private function makeUser(string $role, array $attrs = []): User
    {
        $user = User::factory()->create(array_merge([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ], $attrs));
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user;
    }

    private ?string $lastToken = null;

    private function asToken(string $token)
    {
        // Guard cache would otherwise keep the previous test
        // request's user when switching bearer tokens mid-test.
        if ($this->lastToken !== null && $this->lastToken !== $token) {
            \Illuminate\Support\Facades\Auth::forgetGuards();
        }
        $this->lastToken = $token;

        return $this->withHeader('Authorization', 'Bearer ' . $token);
    }

    private function asOrganizer()
    {
        return $this->asToken($this->token);
    }

    // Step 136 ------------------------------------------------------
    public function test_auth_rejects_non_string_inputs_with_422_not_500(): void
    {
        $this->postJson('/api/auth/login', ['email' => 'ada-org@example.com', 'password' => ['x']])
            ->assertStatus(422);
        $this->postJson('/api/auth/forgot-password', ['email' => ['ada-org@example.com']])
            ->assertStatus(422);
        $this->postJson('/api/auth/register', [
            'name' => str_repeat('a', 300), 'email' => 'new@example.com', 'password' => 'password123',
        ])->assertStatus(422);
    }

    // Step 137 ------------------------------------------------------
    public function test_admin_users_list_role_and_search_are_case_insensitive(): void
    {
        $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/users/list?role=Organizer&search=ADA-ORG')
            ->assertOk()->assertJsonPath('total', 1)
            ->assertJsonPath('users.0.id', $this->organizerUser->id);
    }

    public function test_admin_assign_missing_role_is_404_and_page_is_capped(): void
    {
        $this->actingAs($this->admin, 'sanctum')->postJson('/api/admin/roles/assign', [
            'userIds' => [$this->organizerUser->id], 'roleId' => 999999,
        ])->assertStatus(404);
        $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/users/list?page=100001')->assertStatus(400);
        $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/audit-log/list?page=100001')->assertStatus(400);
    }

    // Step 138 ------------------------------------------------------
    public function test_organizer_update_authorization_precedes_validation(): void
    {
        $attendee = $this->makeUser('attendee');
        $attendeeToken = $attendee->createToken('t')->plainTextToken;
        $this->asToken($attendeeToken)
            ->patchJson('/api/organizers/me/update', ['bio' => str_repeat('x', 501)])
            ->assertStatus(403);

        // Organizer role but no profile -> 404, not 422.
        $noProfile = $this->makeUser('organizer');
        $this->asToken($noProfile->createToken('t')->plainTextToken)
            ->patchJson('/api/organizers/me/update', ['bio' => str_repeat('x', 501)])
            ->assertStatus(404);
        // Avatar upload, same ordering (no file sent at all).
        $this->asToken($noProfile->createToken('t2')->plainTextToken)
            ->postJson('/api/organizers/me/upload-avatar', [])
            ->assertStatus(404);
    }

    public function test_organizer_update_rejects_dangerous_avatar_url(): void
    {
        $this->asOrganizer()->patchJson('/api/organizers/me/update', [
            'avatarUrl' => 'javascript:alert(1)',
        ])->assertStatus(422);
        // Own-storage only: external avatar hosts are rejected,
        // the organizer's own uploaded avatar path is accepted.
        $this->asOrganizer()->patchJson('/api/organizers/me/update', [
            'avatarUrl' => 'https://example.com/a.png',
        ])->assertStatus(422);
        $this->asOrganizer()->patchJson('/api/organizers/me/update', [
            'avatarUrl' => '/storage/avatars/'.$this->organizerUser->id.'/123_abc.png',
        ])->assertOk();
    }

    public function test_avatar_upload_extension_comes_from_mime_not_filename(): void
    {
        Storage::fake('public');
        // Valid 1x1 PNG (the previous fixture had a corrupt IDAT
        // and only passed because the original bytes were stored
        // when GD decoding failed; avatar resize is fail-closed now).
        $png = base64_decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==');
        // Real UploadedFile so finfo sees PNG content while the
        // client filename claims .webp (fake() would fake the MIME).
        $tmp = tempnam(sys_get_temp_dir(), 'avatar');
        file_put_contents($tmp, $png);
        $file = new UploadedFile($tmp, 'evil.webp', null, null, true);

        $res = $this->asOrganizer()->post('/api/organizers/me/upload-avatar', ['avatar' => $file]);
        $res->assertOk();
        $this->assertStringEndsWith('.png', $res->json('avatarUrl'));
        foreach (Storage::disk('public')->allFiles() as $stored) {
            $this->assertStringEndsWith('.png', $stored);
        }
    }

    // Step 139 ------------------------------------------------------
    private function eventPayload(array $overrides = []): array
    {
        return array_merge([
            'title' => 'Gap Concert',
            'start_datetime' => now()->addDays(10)->toDateTimeString(),
            'end_datetime' => now()->addDays(10)->addHours(4)->toDateTimeString(),
            'capacity' => 500, 'status' => 'draft',
        ], $overrides);
    }

    public function test_create_event_valid_early_bird_and_counter_recount(): void
    {
        $this->asOrganizer()->postJson('/api/organizer/events', $this->eventPayload([
            'ticket_tiers' => [[
                'name' => 'Regular', 'price' => 1000, 'quantity' => 100,
                'sales_start_date' => now()->addDay()->toDateTimeString(),
                'sales_end_date' => now()->addDays(9)->toDateTimeString(),
                'early_bird_price' => 800,
                'early_bird_end_date' => now()->addDays(5)->toDateTimeString(),
            ]],
        ]))->assertStatus(201);
        // IncrementTotalEventsCreated (sync queue) recounts: the
        // factory event from setUp plus the one just created.
        $this->assertSame(2, (int) $this->organizer->fresh()->totalEventsCreated);
    }

    public function test_create_event_rejects_bad_sales_window_duplicate_tiers_and_capacity(): void
    {
        $this->asOrganizer()->postJson('/api/organizer/events', $this->eventPayload([
            'ticket_tiers' => [[
                'name' => 'Regular', 'price' => 1000, 'quantity' => 100,
                'sales_start_date' => now()->addDays(5)->toDateTimeString(),
                'sales_end_date' => now()->addDay()->toDateTimeString(),
            ]],
        ]))->assertStatus(422);

        $this->asOrganizer()->postJson('/api/organizer/events', $this->eventPayload([
            'ticket_tiers' => [
                ['name' => 'Regular', 'price' => 1000, 'quantity' => 100],
                ['name' => 'regular', 'price' => 500, 'quantity' => 50],
            ],
        ]))->assertStatus(422);

        $this->asOrganizer()->postJson('/api/organizer/events', $this->eventPayload([
            'capacity' => 'abc',
        ]))->assertStatus(422);
    }

    public function test_event_write_authorization_precedes_validation(): void
    {
        $attendee = $this->makeUser('attendee');
        $this->asToken($attendee->createToken('t')->plainTextToken)
            ->postJson('/api/organizer/events', ['title' => ['bad']])
            ->assertStatus(403);

        $this->asToken($this->otherToken)
            ->patchJson("/api/organizer/events/{$this->event->id}", ['capacity' => 'abc'])
            ->assertStatus(403);

        $this->asOrganizer()
            ->patchJson('/api/organizer/events/999999', ['capacity' => 'abc'])
            ->assertStatus(404);

        // per_page over the cap clamps to 100 (existing contract).
        $this->asOrganizer()->getJson('/api/organizer/events?per_page=500')
            ->assertOk()->assertJsonPath('meta.per_page', 100);
    }

    // Step 140 ------------------------------------------------------
    public function test_ticketing_partial_update_cannot_invert_merged_tier(): void
    {
        // early_bird_price alone vs stored price 1000.
        $this->asOrganizer()->patchJson("/api/organizer/events/{$this->event->id}/ticketing", [
            'ticketTiers' => [[
                'id' => $this->tier->id,
                'early_bird_price' => 1500,
                'early_bird_end_date' => now()->addDays(5)->toDateTimeString(),
            ]],
        ])->assertStatus(422);
        $this->assertNull($this->tier->fresh()->early_bird_price);
    }

    public function test_ticketing_duplicate_tier_id_and_non_owner_ordering(): void
    {
        $this->asOrganizer()->patchJson("/api/organizer/events/{$this->event->id}/ticketing", [
            'ticketTiers' => [
                ['id' => $this->tier->id, 'name' => 'Regular', 'price' => 1000, 'quantity' => 100],
                ['id' => $this->tier->id, 'name' => 'Other', 'price' => 500, 'quantity' => 50],
            ],
        ])->assertStatus(422);

        $this->asToken($this->otherToken)
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing", [
                'ticketTiers' => [['name' => 'X', 'price' => -1, 'quantity' => 0]],
            ])->assertStatus(403);
    }

    public function test_ticketing_idempotency_key_is_bound_to_payload(): void
    {
        $payload = ['ticketTiers' => [
            ['id' => $this->tier->id, 'name' => 'Regular', 'price' => 1000, 'quantity' => 100],
        ]];
        $this->asOrganizer()->withHeader('Idempotency-Key', 'gap-key-1')
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing", $payload)
            ->assertOk();
        // Same key + same payload replays.
        $this->asOrganizer()->withHeader('Idempotency-Key', 'gap-key-1')
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing", $payload)
            ->assertOk();
        // Same key + different payload conflicts, never stale success.
        $changed = $payload;
        $changed['ticketTiers'][0]['price'] = 2000;
        $this->asOrganizer()->withHeader('Idempotency-Key', 'gap-key-1')
            ->patchJson("/api/organizer/events/{$this->event->id}/ticketing", $changed)
            ->assertStatus(409);
        $this->assertSame(1000.0, (float) $this->tier->fresh()->price);
    }
}

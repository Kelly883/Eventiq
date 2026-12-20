<?php

namespace Tests\Feature;

use App\Features\Pricing\Models\PricingWindow;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\Session;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Cache\RateLimiting\Limit;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * PRD steps 331-335 testing gaps (backend side). Deliberate deviations
 * kept: validation is 422 (not the PRD's 400), unknown-email and
 * wrong-password login are indistinguishable (anti-enumeration), and
 * another organizer's dashboard event detail is 404.
 *
 *  - 331: login missing fields; anti-enumeration equality
 *  - 332: profile validation (bio/displayName/URLs/hex/avatarUrl),
 *         avatar type + size rejection
 *  - 333: max_per_customer 0, min>max incl. camelCase aliases
 *  - 334: negative/zero window price, nonexistent/cross-event window,
 *         other-organizer mutation, attendee pricing for missing event
 *  - 335: invalid eventFilter/status, limit/offset pagination
 */
class Testing331To335GapsTest extends TestCase
{
    use RefreshDatabase;

    private User $organizerUser;
    private Organizer $organizer;
    private string $token;
    private string $otherToken;
    private Event $event;
    private TicketTier $tier;

    protected function setUp(): void
    {
        parent::setUp();
        // Validation loops below exceed the production per-minute
        // buckets (e.g. organizer-update is 5/min); raise them here —
        // rate limiting itself is covered by dedicated tests.
        foreach (['organizer-update', 'organizer-avatar', 'organizer-ticketing',
            'ticket-tier-update', 'organizer-pricing', 'organizer-pricing-write',
            'organizer-pricing-preview', 'dashboard-organizer-overview',
            'dashboard-events', 'discovery'] as $bucket) {
            RateLimiter::for($bucket, fn () => Limit::perMinute(9999));
        }
        foreach (['organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }

        $this->organizerUser = User::factory()->create([
            'role' => 'organizer',
            'role_id' => Role::where('name', 'organizer')->value('id'),
            'passwordHash' => Hash::make('secret-password-123'),
        ]);
        $this->organizer = Organizer::factory()->create([
            'user_id' => $this->organizerUser->id,
            'userId' => $this->organizerUser->id,
        ]);
        $this->token = $this->organizerUser->createToken('test-token')->plainTextToken;

        $other = User::factory()->create(['role' => 'organizer']);
        Organizer::factory()->create(['user_id' => $other->id, 'userId' => $other->id]);
        $this->otherToken = $other->createToken('other-token')->plainTextToken;

        $this->event = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'status' => 'published',
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $this->tier = TicketTier::factory()->create([
            'event_id' => $this->event->id,
            'name' => 'General',
            'price' => 5000,
            'quantity' => 100,
        ]);
    }

    private function sessionBearer(User $user): array
    {
        $plain = 'test_token_'.Str::random(32);
        Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plain),
            'expiresAt' => now()->addDays(7),
            'lastActivityAt' => now(),
        ]);

        return ['Authorization' => 'Bearer '.$plain];
    }

    /**
     * bootstrap/app.php deliberately undots validation errors
     * (errors.socialLinks.twitter.0), so Laravel's flat-key
     * assertJsonValidationErrors('socialLinks.twitter') cannot see
     * dotted fields. Assert the nested path + non-empty message.
     */
    private function assertNestedValidationError($response, string $field): void
    {
        $response->assertStatus(422);
        $message = data_get($response->json(), 'errors.'.$field.'.0');
        $this->assertIsString($message, "Missing nested validation error for {$field}");
        $this->assertNotSame('', $message);
    }

    // Step 331 -------------------------------------------------------

    public function test_login_missing_fields_is_422_with_field_errors(): void
    {
        $this->postJson('/api/auth/login', [])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['email', 'password']);

        $this->postJson('/api/auth/login', ['email' => 'not-an-email', 'password' => 'x'])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['email']);
    }

    public function test_login_unknown_email_and_wrong_password_are_indistinguishable(): void
    {
        $unknown = $this->postJson('/api/auth/login', [
            'email' => 'nobody@example.test',
            'password' => 'secret-password-123',
        ]);
        $wrong = $this->postJson('/api/auth/login', [
            'email' => $this->organizerUser->email,
            'password' => 'wrong-password-456',
        ]);

        $unknown->assertStatus(401);
        $wrong->assertStatus(401);
        $this->assertSame($unknown->json('message'), $wrong->json('message'));
        $this->assertSame('Invalid email or password', $unknown->json('message'));
    }

    // Step 332 -------------------------------------------------------

    public function test_profile_update_validation_rejects_bad_bio_name_urls_and_colors(): void
    {
        $headers = $this->sessionBearer($this->organizerUser);
        $cases = [
            [['bio' => str_repeat('a', 501)], 'bio'],
            [['displayName' => ''], 'displayName'],
            [['website' => 'not-a-url'], 'website'],
            [['socialLinks' => ['twitter' => 'javascript:alert(1)']], 'socialLinks.twitter'],
            [['brandingColors' => ['primaryColor' => 'red']], 'brandingColors.primaryColor'],
            [['brandingColors' => ['accentColor' => '#12345']], 'brandingColors.accentColor'],
            [['avatarUrl' => 'javascript:alert(1)'], 'avatarUrl'],
            [['email' => 'not-an-email'], 'email'],
        ];
        foreach ($cases as [$payload, $field]) {
            $this->assertNestedValidationError(
                $this->withHeaders($headers)->patchJson('/api/organizers/me/update', $payload),
                $field
            );
        }

        // Boundary values pass: bio exactly 500, 3-digit hex.
        $this->withHeaders($headers)
            ->patchJson('/api/organizers/me/update', [
                'bio' => str_repeat('a', 500),
                'brandingColors' => ['primaryColor' => '#abc', 'accentColor' => '#A1B2C3'],
            ])
            ->assertOk();
    }

    public function test_avatar_upload_rejects_wrong_type_and_oversize(): void
    {
        $headers = $this->sessionBearer($this->organizerUser);

        $this->withHeaders($headers)
            ->post('/api/organizers/me/upload-avatar', [
                'avatar' => UploadedFile::fake()->create('evil.pdf', 10, 'application/pdf'),
            ], ['Accept' => 'application/json'])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['avatar']);

        $this->withHeaders($headers)
            ->post('/api/organizers/me/upload-avatar', [
                'avatar' => UploadedFile::fake()->image('big.jpg')->size(6000),
            ], ['Accept' => 'application/json'])
            ->assertStatus(413);

        // Missing file is a validation error, not a 500.
        $this->withHeaders($headers)
            ->postJson('/api/organizers/me/upload-avatar', [])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['avatar']);
    }

    // Step 333 -------------------------------------------------------

    public function test_ticketing_rejects_zero_max_per_customer_and_min_above_max(): void
    {
        $url = "/api/organizer/events/{$this->event->id}/ticketing";
        $tier = ['id' => $this->tier->id, 'name' => 'General', 'price' => 5000, 'quantity' => 100];

        $this->assertNestedValidationError(
            $this->withHeader('Authorization', 'Bearer '.$this->token)
                ->patchJson($url, ['ticketTiers' => [$tier + ['max_per_customer' => 0]]]),
            'ticketTiers.0.max_per_customer'
        );

        $this->assertNestedValidationError(
            $this->withHeader('Authorization', 'Bearer '.$this->token)
                ->patchJson($url, ['ticketTiers' => [$tier + ['min_purchase' => 5, 'max_purchase' => 2]]]),
            'ticketTiers.0.max_purchase'
        );

        // CamelCase aliases must not bypass the cross-check.
        $this->assertNestedValidationError(
            $this->withHeader('Authorization', 'Bearer '.$this->token)
                ->patchJson($url, ['ticketTiers' => [$tier + ['minPurchase' => 5, 'maxPurchase' => 2]]]),
            'ticketTiers.0.max_purchase'
        );

        $this->assertNestedValidationError(
            $this->withHeader('Authorization', 'Bearer '.$this->token)
                ->patchJson($url, ['ticketTiers' => [$tier + ['maxPerCustomer' => 0]]]),
            'ticketTiers.0.maxPerCustomer'
        );
    }

    // Step 334 -------------------------------------------------------

    private function windowPayload(array $overrides = []): array
    {
        return array_merge([
            'window_name' => 'Early Bird',
            'ticket_category_id' => $this->tier->id,
            'start_date_time' => now()->addDay()->toDateTimeString(),
            'end_date_time' => now()->addDays(5)->toDateTimeString(),
            'price' => 3500,
            'is_active' => true,
        ], $overrides);
    }

    public function test_pricing_window_rejects_negative_and_zero_price(): void
    {
        foreach ([-100, 0] as $price) {
            $this->withHeader('Authorization', 'Bearer '.$this->token)
                ->postJson("/api/organizer/events/{$this->event->id}/pricing-windows",
                    $this->windowPayload(['price' => $price]))
                ->assertStatus(422)
                ->assertJsonValidationErrors(['price']);
        }
        $this->assertDatabaseCount('pricing_windows', 0);
    }

    public function test_pricing_window_mutations_404_for_missing_or_cross_event_window(): void
    {
        $otherEvent = Event::factory()->create([
            'organizer_id' => $this->organizer->id,
            'start_datetime' => now()->addDays(20),
            'end_datetime' => now()->addDays(20)->addHours(4),
        ]);
        $foreignWindow = PricingWindow::factory()->create([
            'event_id' => $otherEvent->id,
            'ticket_category_id' => $this->tier->id,
        ]);

        foreach ([999999, $foreignWindow->id] as $windowId) {
            $this->withHeader('Authorization', 'Bearer '.$this->token)
                ->patchJson("/api/organizer/events/{$this->event->id}/pricing-windows/{$windowId}",
                    ['price' => 1000])
                ->assertStatus(404);
            $this->withHeader('Authorization', 'Bearer '.$this->token)
                ->deleteJson("/api/organizer/events/{$this->event->id}/pricing-windows/{$windowId}")
                ->assertStatus(404);
        }
        $this->assertNull($foreignWindow->fresh()->deleted_at);
    }

    public function test_pricing_window_other_organizer_cannot_mutate_or_preview(): void
    {
        $window = PricingWindow::factory()->create([
            'event_id' => $this->event->id,
            'ticket_category_id' => $this->tier->id,
        ]);

        $this->withHeader('Authorization', 'Bearer '.$this->otherToken)
            ->patchJson("/api/organizer/events/{$this->event->id}/pricing-windows/{$window->id}",
                ['price' => 1])
            ->assertStatus(403);
        $this->withHeader('Authorization', 'Bearer '.$this->otherToken)
            ->deleteJson("/api/organizer/events/{$this->event->id}/pricing-windows/{$window->id}")
            ->assertStatus(403);
        $this->withHeader('Authorization', 'Bearer '.$this->otherToken)
            ->getJson("/api/organizer/events/{$this->event->id}/pricing/preview")
            ->assertStatus(403);

        $this->assertNull($window->fresh()->deleted_at);
    }

    public function test_attendee_pricing_404_for_nonexistent_event(): void
    {
        $this->getJson('/api/events/999999/pricing')->assertStatus(404);
    }

    // Step 335 -------------------------------------------------------

    public function test_dashboard_rejects_invalid_event_filter_and_status(): void
    {
        $this->withHeader('Authorization', 'Bearer '.$this->token)
            ->getJson('/api/organizer/dashboard/overview?eventFilter=banana')
            ->assertStatus(422)
            ->assertJsonValidationErrors(['eventFilter']);

        $this->withHeader('Authorization', 'Bearer '.$this->token)
            ->getJson('/api/organizer/dashboard/events?status=banana')
            ->assertStatus(422)
            ->assertJsonValidationErrors(['status']);

        $this->withHeader('Authorization', 'Bearer '.$this->token)
            ->getJson('/api/organizer/dashboard/events?limit=0')
            ->assertStatus(422)
            ->assertJsonValidationErrors(['limit']);
    }

    public function test_dashboard_events_limit_offset_pagination(): void
    {
        Event::factory()->count(4)->create([
            'organizer_id' => $this->organizer->id,
            'status' => 'published',
        ]);

        $first = $this->withHeader('Authorization', 'Bearer '.$this->token)
            ->getJson('/api/organizer/dashboard/events?limit=2&offset=0')
            ->assertOk();
        $second = $this->withHeader('Authorization', 'Bearer '.$this->token)
            ->getJson('/api/organizer/dashboard/events?limit=2&offset=2')
            ->assertOk();

        $this->assertSame(5, $first->json('pagination.total'));
        $this->assertCount(2, $first->json('events'));
        $this->assertCount(2, $second->json('events'));
        $firstIds = collect($first->json('events'))->pluck('id')->all();
        $secondIds = collect($second->json('events'))->pluck('id')->all();
        $this->assertSame([], array_intersect($firstIds, $secondIds));
    }
}

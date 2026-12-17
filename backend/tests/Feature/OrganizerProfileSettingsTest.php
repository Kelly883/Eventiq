<?php

namespace Tests\Feature;

use App\Models\Organizer;
use App\Models\Session;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

class OrganizerProfileSettingsTest extends TestCase
{
    use RefreshDatabase;

    private function bearerFor(User $user): array
    {
        $plainToken = 'test_token_' . Str::random(32);
        Session::create([
            'userId' => $user->id,
            'token' => hash('sha256', $plainToken),
            'expiresAt' => now()->addDays(7),
            'lastActivityAt' => now(),
        ]);

        return ['Authorization' => 'Bearer ' . $plainToken];
    }

    private function makeOrganizer(array $organizerAttrs = [], array $userAttrs = []): array
    {
        $user = User::factory()->create($userAttrs);
        $organizer = Organizer::factory()->create(array_merge([
            'user_id' => $user->id,
            'userId' => $user->id,
        ], $organizerAttrs));

        return [$user, $organizer];
    }

    public function test_settings_require_authentication(): void
    {
        $this->getJson('/api/organizers/me/profile-settings')->assertUnauthorized();
        $this->putJson('/api/organizers/me/profile-settings', ['isPublic' => false])->assertUnauthorized();
    }

    public function test_non_organizer_gets_403(): void
    {
        $user = User::factory()->create(['role' => 'attendee']);

        $this->withHeaders($this->bearerFor($user))
            ->getJson('/api/organizers/me/profile-settings')
            ->assertForbidden();
    }

    public function test_organizer_role_without_profile_row_gets_404(): void
    {
        $user = User::factory()->create(['role' => 'organizer']);

        $this->withHeaders($this->bearerFor($user))
            ->getJson('/api/organizers/me/profile-settings')
            ->assertNotFound();
    }

    public function test_get_settings_returns_enforced_flags_and_readonly_counters(): void
    {
        [$user, $organizer] = $this->makeOrganizer([
            'isPublic' => true,
            'emailPublic' => true,
            'totalEventsCreated' => 4,
            'totalTicketsSold' => 120,
            'notificationPreferences' => ['eventReminders' => true],
        ]);

        $this->withHeaders($this->bearerFor($user))
            ->getJson('/api/organizers/me/profile-settings')
            ->assertOk()
            ->assertJsonPath('data.organizerId', $organizer->id)
            ->assertJsonPath('data.isPublic', true)
            ->assertJsonPath('data.emailPublic', true)
            // ticketSales defaults on when never set.
            ->assertJsonPath('data.notificationPreferences.ticketSales', true)
            ->assertJsonPath('data.totalEventsCreated', 4)
            ->assertJsonPath('data.totalTicketsSold', 120);
    }

    public function test_update_settings_persists_and_merges_notification_preferences(): void
    {
        [$user, $organizer] = $this->makeOrganizer([
            'isPublic' => true,
            'notificationPreferences' => ['ticketSales' => true, 'eventReminders' => true],
        ]);

        $this->withHeaders($this->bearerFor($user))
            ->putJson('/api/organizers/me/profile-settings', [
                'isPublic' => false,
                'emailPublic' => true,
                'notificationPreferences' => ['ticketSales' => false],
                // Counters are read-only; this must be ignored.
                'totalTicketsSold' => 99999,
            ])
            ->assertOk()
            ->assertJsonPath('data.isPublic', false)
            ->assertJsonPath('data.notificationPreferences.ticketSales', false);

        $organizer->refresh();
        $this->assertFalse((bool) $organizer->isPublic);
        $this->assertTrue((bool) $organizer->emailPublic);
        $this->assertFalse($organizer->wantsTicketSaleNotifications());
        // Unrelated stored preference keys survive the merge.
        $this->assertTrue($organizer->notificationPreferences['eventReminders']);
        $this->assertNotSame(99999, (int) $organizer->totalTicketsSold);
    }

    public function test_update_settings_validates_booleans(): void
    {
        [$user] = $this->makeOrganizer();

        $this->withHeaders($this->bearerFor($user))
            ->putJson('/api/organizers/me/profile-settings', ['isPublic' => 'banana'])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('isPublic');
    }

    public function test_private_profile_is_hidden_from_public_and_visible_to_owner(): void
    {
        [$user, $organizer] = $this->makeOrganizer(['isPublic' => false]);

        $this->getJson('/api/organizers/' . $organizer->id)->assertNotFound();

        $this->withHeaders($this->bearerFor($user))
            ->getJson('/api/organizers/' . $organizer->id)
            ->assertOk();
    }

    public function test_visibility_flags_gate_public_profile_fields(): void
    {
        [, $organizer] = $this->makeOrganizer([
            'isPublic' => true,
            'emailPublic' => false,
            'phonePublic' => true,
            'hideSocialLinks' => true,
            'hideBrandingColors' => false,
        ]);

        $response = $this->getJson('/api/organizers/' . $organizer->id)->assertOk();
        $data = $response->json('data');
        $this->assertArrayNotHasKey('email', $data);
        $this->assertArrayHasKey('phone', $data);
        $this->assertArrayNotHasKey('socialLinks', $data);
        $this->assertArrayHasKey('brandingColors', $data);
    }

    public function test_profile_update_via_bearer_and_platform_fields_not_self_service(): void
    {
        [$user, $organizer] = $this->makeOrganizer([
            'verificationStatus' => 'unverified',
            'commissionRate' => 10,
        ]);

        $this->withHeaders($this->bearerFor($user))
            ->patchJson('/api/organizers/me/update', [
                'displayName' => 'Renamed Events',
                'bio' => 'New bio',
                // Platform-controlled: must not be self-assignable.
                'verificationStatus' => 'verified',
                'commissionRate' => 0,
            ])
            ->assertOk()
            ->assertJsonPath('data.displayName', 'Renamed Events');

        $organizer->refresh();
        $this->assertSame('Renamed Events', $organizer->displayName);
        $this->assertSame('unverified', $organizer->verificationStatus);
        $this->assertSame('10.00', (string) $organizer->commissionRate);
    }

    public function test_ticket_sale_notification_gate_defaults_on_and_opts_out(): void
    {
        [, $default] = $this->makeOrganizer(['notificationPreferences' => null]);
        $this->assertTrue($default->wantsTicketSaleNotifications());

        [, $optedOut] = $this->makeOrganizer([
            'notificationPreferences' => ['ticketSales' => false],
        ]);
        $this->assertFalse($optedOut->wantsTicketSaleNotifications());
    }
}

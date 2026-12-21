<?php

namespace Tests\Feature;

use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * CI #763 (Postgres): a non-UUID segment on a uuid-column route threw
 * SQLSTATE 22P02 (500) instead of 404. SQLite silently 404s, so these
 * assertions only bite on Postgres — they must pass on both.
 */
class InvalidUuidRouteGuardTest extends TestCase
{
    use RefreshDatabase;

    private string $organizerToken;
    private string $attendeeToken;

    protected function setUp(): void
    {
        parent::setUp();
        $mk = function (string $role) {
            $u = User::factory()->create(['role' => $role, 'status' => 'active']);
            $u->roles()->attach(Role::firstOrCreate(['name' => $role], ['description' => $role]));
            return $u;
        };
        $organizerUser = $mk('organizer');
        Organizer::factory()->create(['user_id' => $organizerUser->id]);
        $this->organizerToken = $organizerUser->createToken('test')->plainTextToken;
        $this->attendeeToken = $mk('attendee')->createToken('test')->plainTextToken;
    }

    public function test_invalid_uuid_segments_404_not_500(): void
    {
        $org = ['Authorization' => 'Bearer ' . $this->organizerToken];
        $att = ['Authorization' => 'Bearer ' . $this->attendeeToken];

        // uuid-column routes
        $this->withHeaders($att)->getJson('/api/user/transactions/999999')->assertNotFound();
        $this->withHeaders($att)->postJson('/api/user/payment-methods/charges/999999/submit-action', [])->assertNotFound();
        $this->withHeaders($org)->deleteJson('/api/developer/webhooks/999999')->assertNotFound();
        $this->withHeaders($org)->postJson('/api/developer/webhooks/abc/rotate-secret')->assertNotFound();
        $this->withHeaders($org)->postJson('/api/developer/webhooks/abc/test')->assertNotFound();

        // bigint-column routes (inverse cast)
        $this->withHeaders($org)->deleteJson('/api/organizer/api-keys/abc')->assertNotFound();
        $this->withHeaders($org)->deleteJson('/api/developer/api-keys/abc')->assertNotFound();
        $this->withHeaders($org)->postJson('/api/developer/api-keys/abc/rotate')->assertNotFound();
        $this->withHeaders($org)->postJson('/api/organizer/payout-methods/abc/verify')->assertNotFound();
        $this->withHeaders($org)->deleteJson('/api/organizer/payout-methods/abc')->assertNotFound();
    }

    public function test_over_int64_digit_segments_404_not_500(): void
    {
        // whereNumber('[0-9]+') let >int64 digit strings reach Postgres
        // bigint columns -> SQLSTATE 22003 (500). Numeric route params
        // are now capped at 18 digits (max 999... < PHP_INT_MAX), so
        // these are routing 404s on both engines.
        $org = ['Authorization' => 'Bearer ' . $this->organizerToken];
        $huge = '99999999999999999999999999'; // 26 digits
        $justOver = '9223372036854775808';    // PHP_INT_MAX + 1

        $this->withHeaders($org)->deleteJson("/api/organizer/api-keys/{$huge}")->assertNotFound();
        $this->withHeaders($org)->deleteJson("/api/developer/api-keys/{$justOver}")->assertNotFound();
        $this->withHeaders($org)->postJson("/api/developer/api-keys/{$huge}/rotate")->assertNotFound();
        $this->withHeaders($org)->postJson("/api/organizer/payout-methods/{$huge}/verify")->assertNotFound();
        $this->withHeaders($org)->deleteJson("/api/organizer/payout-methods/{$justOver}")->assertNotFound();
        $this->getJson("/api/events/{$huge}")->assertNotFound();
        $this->getJson("/api/organizers/{$huge}")->assertNotFound();
    }
}

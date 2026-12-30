<?php

namespace Tests\Feature;

use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\User;
use App\Services\PaymentGatewayService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Organizer form-submit audit 2026-12-30: closes the submit-path
 * gaps the dashboard button test never exercised — payout-method
 * verify success/ownership, soft-deleted event restore, avatar
 * happy path — and pins the autocommit shape (no schema
 * introspection) for profile update/settings after the Neon
 * pooler 25P02 conversions. Gateway mocked; no live calls.
 */
class OrganizerFormsAudit20261230Test extends TestCase
{
    use RefreshDatabase;
    use MockeryPHPUnitIntegration;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
    }

    /** @return array{0: User, 1: Organizer} */
    private function makeOrganizer(): array
    {
        $user = User::factory()->create([
            'role' => 'organizer',
            'role_id' => Role::where('name', 'organizer')->value('id'),
        ]);
        $user->roles()->syncWithoutDetaching([Role::where('name', 'organizer')->value('id')]);
        $organizer = Organizer::create([
            'user_id' => $user->id,
            'userId' => $user->id,
            'displayName' => $user->name,
            'email' => $user->email,
            'verificationStatus' => 'unverified',
            'currency' => 'NGN',
            'isPublic' => true,
        ]);

        return [$user, $organizer];
    }

    public function test_payout_method_verify_success_updates_name_and_status(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $method = OrganizerPayoutMethod::create([
            'organizer_id' => $organizer->id,
            'bank_code' => '058',
            'bank_name' => 'GTBank',
            'account_number' => '0123456789',
            'account_name' => 'Typed Name',
            'gateway' => 'paystack',
            'is_default' => true,
            'verification_status' => 'pending',
        ]);
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->once()
            ->with('paystack', '0123456789', '058')
            ->andReturn(['account_name' => 'Bank Resolved Name']);
        $this->app->instance(PaymentGatewayService::class, $mock);

        $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/payout-methods/{$method->id}/verify", [])
            ->assertOk();

        $method->refresh();
        $this->assertSame('Bank Resolved Name', $method->account_name);
        $this->assertSame('paystack', $method->gateway);
        $this->assertSame('verified', $method->verification_status);
        $this->assertNotNull($method->verified_at);
    }

    public function test_payout_method_verify_other_organizers_method_is_404(): void
    {
        [, $owner] = $this->makeOrganizer();
        [$intruder] = $this->makeOrganizer();
        $method = OrganizerPayoutMethod::create([
            'organizer_id' => $owner->id,
            'bank_code' => '058',
            'bank_name' => 'GTBank',
            'account_number' => '0123456789',
            'account_name' => 'Owner Name',
            'is_default' => true,
            'verification_status' => 'pending',
        ]);

        $this->actingAs($intruder, 'sanctum')
            ->postJson("/api/organizer/payout-methods/{$method->id}/verify", [])
            ->assertNotFound();
        $this->assertSame('pending', $method->fresh()->verification_status);
    }

    public function test_event_restore_success_ownership_and_not_deleted(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        [$other] = $this->makeOrganizer();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'draft',
        ]);

        // Not deleted yet: 404.
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/events/{$event->id}/restore")
            ->assertNotFound();

        $event->delete();
        $this->assertTrue($event->fresh()->trashed());

        // Another organizer cannot restore it.
        $this->actingAs($other, 'sanctum')
            ->postJson("/api/organizer/events/{$event->id}/restore")
            ->assertForbidden();
        $this->assertTrue(Event::withTrashed()->find($event->id)->trashed());

        // Owner restores.
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/organizer/events/{$event->id}/restore")
            ->assertOk()
            ->assertJsonPath('message', 'Event restored successfully.');
        $this->assertFalse(Event::withTrashed()->find($event->id)->trashed());
    }

    public function test_avatar_upload_happy_path_persists_url(): void
    {
        Storage::fake('public');
        [$user, $organizer] = $this->makeOrganizer();

        $file = UploadedFile::fake()->image('avatar.jpg', 200, 200);
        $response = $this->actingAs($user, 'sanctum')
            ->post('/api/organizers/me/upload-avatar', ['avatar' => $file]);

        $response->assertOk()->assertJsonStructure(['avatarUrl']);
        $this->assertNotEmpty($organizer->fresh()->avatarUrl);
        $this->assertSame($response->json('avatarUrl'), $organizer->fresh()->avatarUrl);
    }

    public function test_profile_update_and_settings_run_no_schema_introspection(): void
    {
        [$user, $organizer] = $this->makeOrganizer();

        $queries = [];
        DB::listen(function ($query) use (&$queries) {
            $queries[] = strtolower($query->sql);
        });

        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/organizers/me/update', ['displayName' => 'Renamed Organizer'])
            ->assertOk();
        $this->actingAs($user, 'sanctum')
            ->putJson('/api/organizers/me/profile-settings', ['isPublic' => false])
            ->assertOk();

        $this->assertSame('Renamed Organizer', $organizer->fresh()->displayName);
        $this->assertFalse((bool) $organizer->fresh()->isPublic);
        foreach ($queries as $sql) {
            if (str_contains($sql, 'pg_attribute') || str_contains($sql, 'information_schema')) {
                // The audit logger's deliberate uncached
                // audit_logs.target_name probe is the one allowed
                // introspection (autocommit, after the write,
                // failure-swallowed). Organizer tables must not
                // be introspected in the submit path.
                $this->assertStringContainsString('audit_logs', $sql);
            }
        }
    }
}

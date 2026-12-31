<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\Session;
use App\Models\TicketTier;
use App\Models\User;
use App\Support\ProductionConfigGuard;
use App\Support\TierImageUrl;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Regression tests for audit partials set D:
 * #1 seeded-admin rotation robustness, #3 legacy compliance
 * reports, #28 superadmin live holders, #53 legacy organizer
 * emails, #73 legacy tier images, #74/#75 prod config guard.
 * (#21 two_factor retention is owner Kelechi's pending decision,
 * deliberately untested/unchanged; #109 SSE client disable is
 * covered in frontend securityAudit106_113.test.tsx.)
 */
class SecurityAuditPartialsDTest extends TestCase
{
    use RefreshDatabase;

    private function makeUser(string $role = 'attendee', array $attrs = []): User
    {
        $roleModel = Role::firstOrCreate(['name' => $role], ['description' => $role, 'isSystemRole' => true]);
        $user = User::factory()->create(array_merge([
            'role' => $role, 'role_id' => $roleModel->id,
            'status' => 'active', 'emailVerified' => true,
        ], $attrs));
        $user->roles()->syncWithoutDetaching([$roleModel->id]);

        return $user->fresh();
    }

    // ── #1/#28 ────────────────────────────────────────────────────

    public function test_rotate_seeded_admin_dry_run_writes_nothing_then_apply_rotates_case_variant(): void
    {
        $admin = $this->makeUser('admin', [
            'email' => 'Keltech2025@Gmail.com',
            'passwordHash' => Hash::make('previously-known-value'),
        ]);
        $session = Session::create([
            'userId' => $admin->id,
            'token' => hash('sha256', Str::random(64)),
            'expiresAt' => now()->addDay(),
        ]);
        $admin->createToken('cli');
        DB::table('password_reset_tokens')->insert([
            'id' => (string) Str::uuid(), 'userId' => $admin->id,
            'token' => Str::random(64), 'expiresAt' => now()->addHour(),
        ]);

        $this->artisan('security:rotate-seeded-admin')->assertExitCode(0);
        $this->assertTrue(Hash::check('previously-known-value', $admin->fresh()->passwordHash));
        $this->assertNull($session->fresh()->revokedAt);

        $this->artisan('security:rotate-seeded-admin', ['--apply' => true])->assertExitCode(0);
        $admin->refresh();
        $this->assertFalse(Hash::check('previously-known-value', $admin->passwordHash));
        $this->assertTrue((bool) $admin->must_change_password);
        $this->assertNotNull($admin->password_changed_at);
        $this->assertNotNull($session->fresh()->revokedAt);
        $this->assertSame(0, DB::table('personal_access_tokens')
            ->where('tokenable_id', $admin->id)->count());
        $this->assertSame(0, DB::table('password_reset_tokens')->count());
    }

    public function test_demote_seeded_superadmin_refused_when_sole_holder(): void
    {
        $seeded = $this->makeUser('superadmin', [
            'email' => 'keltech2025@gmail.com',
            'passwordHash' => Hash::make('previously-known-value'),
        ]);

        $this->artisan('security:rotate-seeded-admin', [
            '--apply' => true, '--demote-seeded-superadmin' => true,
        ])->assertExitCode(1);
        // Refusal writes nothing at all, rotation included.
        $this->assertTrue(Hash::check('previously-known-value', $seeded->fresh()->passwordHash));
        $this->assertTrue($seeded->fresh()->isSuperAdmin());
    }

    public function test_demote_seeded_superadmin_with_second_holder(): void
    {
        $seeded = $this->makeUser('superadmin', ['email' => 'keltech2025@gmail.com']);
        $this->makeUser('superadmin');

        $this->artisan('security:rotate-seeded-admin', [
            '--apply' => true, '--demote-seeded-superadmin' => true,
        ])->assertExitCode(0);
        $seeded->refresh();
        $this->assertFalse($seeded->isSuperAdmin());
        $this->assertSame('admin', $seeded->role);
    }

    // ── #3 ────────────────────────────────────────────────────────

    public function test_legacy_compliance_report_migrated_and_public_copy_scrubbed(): void
    {
        config(['filesystems.disks.s3.key' => null, 'filesystems.disks.s3.secret' => null,
            'filesystems.disks.s3.bucket' => null]);
        Storage::fake('local');
        Storage::fake('public');
        $legacyPath = 'compliance-reports/7-order_summary-20261201000000.csv';
        Storage::disk('public')->put($legacyPath, "a,b\n1,2\n");
        Storage::disk('public')->put('compliance-reports/orphan.csv', 'x');
        $id = DB::table('compliance_report_generations')->insertGetId([
            'report_code' => 'order_summary', 'status' => 'ready',
            'result_location' => $legacyPath,
            'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->artisan('compliance:migrate-legacy-reports')->assertExitCode(0);
        Storage::disk('public')->assertExists($legacyPath);
        $this->assertSame($legacyPath, DB::table('compliance_report_generations')
            ->where('id', $id)->value('result_location'));

        $this->artisan('compliance:migrate-legacy-reports', [
            '--apply' => true, '--scrub-orphans' => true,
        ])->assertExitCode(0);
        $newPath = DB::table('compliance_report_generations')
            ->where('id', $id)->value('result_location');
        $this->assertNotSame($legacyPath, $newPath);
        Storage::disk('local')->assertExists($newPath);
        $this->assertSame("a,b\n1,2\n", Storage::disk('local')->get($newPath));
        Storage::disk('public')->assertMissing($legacyPath);
        Storage::disk('public')->assertMissing('compliance-reports/orphan.csv');
    }

    // ── #53 ───────────────────────────────────────────────────────

    public function test_legacy_planted_organizer_email_not_published_and_scrubbed(): void
    {
        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $owner->id, 'userId' => $owner->id,
            'email' => 'victim@example.com', 'emailPublic' => true, 'isPublic' => true,
        ]);
        $matching = Organizer::factory()->create([
            'user_id' => $this->makeUser('organizer')->id,
            'email' => null, 'isPublic' => true,
        ]);
        $matchingOwner = User::find($matching->user_id);
        $matching->forceFill(['email' => $matchingOwner->email, 'emailPublic' => true])->save();

        $this->assertArrayNotHasKey('email', $organizer->fresh()->getPublicProfile());
        $this->assertSame($matchingOwner->email, $matching->fresh()->getPublicProfile()['email']);

        $this->artisan('organizers:scrub-legacy-emails')->assertExitCode(0);
        $this->assertSame('victim@example.com', $organizer->fresh()->email);

        $this->artisan('organizers:scrub-legacy-emails', ['--apply' => true])->assertExitCode(0);
        $this->assertNull($organizer->fresh()->email);
        $this->assertFalse((bool) $organizer->fresh()->emailPublic);
        $this->assertSame($matchingOwner->email, $matching->fresh()->email);
    }

    // ── #73 ───────────────────────────────────────────────────────

    public function test_legacy_tier_image_revalidated_on_read_and_scrubbed(): void
    {
        config(['app.env' => 'production',
            'ticketing.tier_image_allowed_hosts' => 'cdn.example.com']);
        $this->assertNull(TierImageUrl::sanitize('http://127.0.0.1:8080/x.png'));
        $this->assertNull(TierImageUrl::sanitize('http://cdn.example.com/x.png'));
        $this->assertSame('https://cdn.example.com/x.png',
            TierImageUrl::sanitize('https://cdn.example.com/x.png'));

        $owner = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create(['user_id' => $owner->id, 'userId' => $owner->id]);
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $legacy = TicketTier::factory()->create([
            'event_id' => $event->id, 'tier_image_url' => 'http://127.0.0.1:8080/x.png',
        ]);
        $good = TicketTier::factory()->create([
            'event_id' => $event->id, 'tier_image_url' => 'https://cdn.example.com/x.png',
        ]);

        $resource = new \App\Features\Ticketing\Resources\TicketTierResource($legacy);
        $this->assertNull($resource->toArray(request())['tier_image_url']);

        $this->artisan('ticketing:scrub-legacy-tier-images')->assertExitCode(0);
        $this->assertNotNull($legacy->fresh()->tier_image_url);
        $this->artisan('ticketing:scrub-legacy-tier-images', ['--apply' => true])->assertExitCode(0);
        $this->assertNull($legacy->fresh()->tier_image_url);
        $this->assertSame('https://cdn.example.com/x.png', $good->fresh()->tier_image_url);
    }

    // ── #74/#75 ───────────────────────────────────────────────────

    public function test_production_config_guard_overrides_log_mailer_and_debug(): void
    {
        config(['app.env' => 'production', 'mail.default' => 'log',
            'logging.channels.single.level' => 'debug',
            'logging.channels.daily.level' => 'warning']);
        $applied = ProductionConfigGuard::enforce();
        $this->assertSame('smtp', config('mail.default'));
        $this->assertSame('info', config('logging.channels.single.level'));
        $this->assertSame('warning', config('logging.channels.daily.level'));
        $this->assertGreaterThanOrEqual(2, count($applied));

        config(['app.env' => 'local', 'mail.default' => 'log',
            'logging.channels.single.level' => 'debug']);
        $this->assertSame([], ProductionConfigGuard::enforce());
        $this->assertSame('log', config('mail.default'));
    }
}

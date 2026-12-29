<?php
namespace Tests\Feature;

use App\Features\Refunds\Services\GuestRefundTokenService;
use App\Models\Role;
use App\Models\User;
use App\Support\TotpService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class SecurityRemainingItemsTest extends TestCase
{
    use RefreshDatabase;

    public function test_totp_rfc6238_and_recovery(): void
    {
        $secret = TotpService::generateSecret();
        $code = TotpService::codeForCounter($secret, intdiv(time(), 30));
        $this->assertTrue(TotpService::verify($secret, $code));
        $this->assertFalse(TotpService::verify($secret, '000000') && $code !== '000000');
        $this->assertCount(8, TotpService::generateRecoveryCodes());
    }

    public function test_admin_2fa_setup_confirm_and_login_gate(): void
    {
        $admin = User::factory()->create(['email' => 'admin2fa@example.com', 'passwordHash' => Hash::make('secret-password')]);
        $role = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        $admin->roles()->syncWithoutDetaching([$role->id]);
        $admin->forceFill(['role' => 'admin'])->save();

        // Setup/confirm require password re-authentication (stolen
        // session alone must not enrol an attacker's factor).
        $setup = $this->actingAs($admin, 'sanctum')->postJson('/api/auth/2fa/setup', ['password' => 'secret-password'])->assertOk();
        $secret = $setup->json('secret');
        $code = TotpService::codeForCounter($secret, intdiv(time(), 30));
        $confirm = $this->actingAs($admin, 'sanctum')->postJson('/api/auth/2fa/confirm', ['password' => 'secret-password', 'code' => $code])->assertOk();
        $this->assertCount(8, $confirm->json('recovery_codes'));

        // Login without code -> 428, wrong code -> 422, right code -> token.
        $this->postJson('/api/auth/login', ['email' => 'admin2fa@example.com', 'password' => 'secret-password'])
            ->assertStatus(428)->assertJsonPath('two_factor_required', true);
        $this->postJson('/api/auth/login', ['email' => 'admin2fa@example.com', 'password' => 'secret-password', 'two_factor_code' => '000000'])
            ->assertStatus(422)->assertJsonPath('two_factor_required', true);
        // Confirming code is consumed (replay protection): use next step.
        $code = TotpService::codeForCounter($secret, intdiv(time(), 30) + 1);
        $this->postJson('/api/auth/login', ['email' => 'admin2fa@example.com', 'password' => 'secret-password', 'two_factor_code' => $code])
            ->assertOk()->assertJsonStructure(['token']);
        // Recovery code works once.
        $recovery = $confirm->json('recovery_codes.0');
        $this->postJson('/api/auth/login', ['email' => 'admin2fa@example.com', 'password' => 'secret-password', 'two_factor_code' => $recovery])->assertOk();
        $this->postJson('/api/auth/login', ['email' => 'admin2fa@example.com', 'password' => 'secret-password', 'two_factor_code' => $recovery])->assertStatus(422);
    }

    public function test_guest_token_signed_expiring_scoped_single_use(): void
    {
        $svc = app(GuestRefundTokenService::class);
        $ticketId = (string) \Illuminate\Support\Str::uuid();
        $token = $svc->issue($ticketId, 'guest@example.com');
        $this->assertNotNull($svc->verify($token, $ticketId));
        $this->assertNull($svc->verify($token, (string) \Illuminate\Support\Str::uuid()));
        $this->assertNull($svc->verify($token . 'x', $ticketId));
        $this->assertNotNull($svc->verify($token, $ticketId, consume: true));
        $this->assertNull($svc->verify($token, $ticketId));
        $expired = $svc->issue($ticketId, 'guest@example.com', -1);
        $this->assertNull($svc->verify($expired, $ticketId));
    }

    public function test_guest_token_endpoint_generic_202(): void
    {
        $this->postJson('/api/refunds/guest-token', ['ticket_id' => (string) \Illuminate\Support\Str::uuid(), 'email' => 'nobody@example.com'])
            ->assertStatus(202);
    }

    public function test_qr_purge_dry_run_then_force(): void
    {
        Storage::fake('public');
        Storage::disk('public')->put('qrcodes/ticket-1.svg', '<svg/>');
        Storage::disk('public')->put('avatars/keep.txt', 'x');
        Artisan::call('qr:purge-public-images');
        Storage::disk('public')->assertExists('qrcodes/ticket-1.svg');
        Artisan::call('qr:purge-public-images', ['--force' => true]);
        Storage::disk('public')->assertMissing('qrcodes/ticket-1.svg');
        Storage::disk('public')->assertExists('avatars/keep.txt');
    }

    public function test_csp_report_aggregates_sanitized(): void
    {
        $payload = ['csp-report' => [
            'violated-directive' => 'script-src',
            'blocked-uri' => 'https://evil.example/x.js?token=secret',
            'document-uri' => 'https://eventiq-frontend.onrender.com/events/13?x=1',
        ]];
        $this->postJson('/api/csp-report', $payload)->assertNoContent();
        $this->postJson('/api/csp-report', $payload)->assertNoContent();
        $this->assertDatabaseCount('csp_violation_reports', 1);
        $row = \Illuminate\Support\Facades\DB::table('csp_violation_reports')->first();
        $this->assertSame(2, (int) $row->hits);
        $this->assertStringNotContainsString('secret', $row->blocked_uri);
    }
}

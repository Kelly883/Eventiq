<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\OrganizerOnboarding\Services\OrganizerVerificationService;
use App\Features\Payment\Models\OrganizerPayoutMethod;
use App\Features\Payment\Services\PaystackService;
use App\Features\Payment\Services\PayoutService;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\SettlementPolicy;
use App\Features\Payouts\Services\PayoutTransferService;
use App\Features\Payouts\Services\SettlementService;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use App\Services\PaymentGatewayService;
use App\Services\TicketDeliveryService;
use Carbon\Carbon;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Mockery;
use Mockery\Adapter\Phpunit\MockeryPHPUnitIntegration;
use Tests\TestCase;

/**
 * Organizer onboarding + Tier 0 verification gates.
 * SMS and gateway account resolution are mocked; no live calls.
 */
class OrganizerOnboardingTest extends TestCase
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

    private function makeUser(string $role = 'attendee'): User
    {
        $user = User::factory()->create([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
        ]);
        $user->roles()->syncWithoutDetaching([Role::where('name', $role)->value('id')]);

        return $user;
    }

    private function makeOrganizer(array $attrs = [], string $role = 'organizer'): array
    {
        $user = $this->makeUser($role);
        $organizer = Organizer::create(array_merge([
            'user_id' => $user->id,
            'userId' => $user->id,
            'displayName' => $user->name,
            'email' => $user->email,
            'verificationStatus' => 'unverified',
            'currency' => 'NGN',
            'isPublic' => true,
        ], $attrs));

        return [$user, $organizer];
    }

    private function mockSms(?string &$capturedCode = null): void
    {
        config([
            'ticket-delivery.sms.api_key' => 'test-key',
            'ticket-delivery.sms.sender_id' => 'Eventiq',
        ]);
        $mock = Mockery::mock(TicketDeliveryService::class);
        $mock->shouldReceive('sendViaSms')
            ->andReturnUsing(function ($phone, $message) use (&$capturedCode) {
                if (preg_match('/code is (\d{6})/', $message, $m)) {
                    $capturedCode = $m[1];
                }

                return ['sent' => true, 'message_id' => 'sms_1'];
            });
        $this->app->instance(TicketDeliveryService::class, $mock);
    }

    private function mockBankResolve(string $resolvedName): void
    {
        $mock = Mockery::mock(PaymentGatewayService::class);
        $mock->shouldReceive('resolveBankAccount')
            ->andReturn(['account_name' => $resolvedName]);
        $this->app->instance(PaymentGatewayService::class, $mock);
    }

    // ---- become ----------------------------------------------------

    public function test_become_is_idempotent_and_creates_unverified_profile(): void
    {
        $user = $this->makeUser('attendee');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertCreated()
            ->assertJsonPath('organizer.displayName', $user->name)
            ->assertJsonPath('organizer.verificationStatus', 'unverified')
            ->assertJsonFragment(['roles' => ['attendee', 'organizer']]);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertOk();

        $this->assertSame(1, Organizer::where('user_id', $user->id)->count());
        $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
        $this->assertDatabaseHas('audit_logs', ['action' => 'organizer.onboarded']);
    }

    public function test_become_preserves_admin_role_and_primary_routing(): void
    {
        $admin = $this->makeUser('admin');

        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertCreated()
            ->assertJsonFragment(['roles' => ['admin', 'organizer']]);

        $admin->refresh();
        $this->assertTrue($admin->isAdmin());
        $this->assertSame('admin', $admin->role);
        // Login routing precedence: admin surfaces still reachable.
        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/organizers')
            ->assertOk();
    }

    public function test_become_as_superadmin_admin_attendee_multi_role(): void
    {
        // Production shape: promoted via SQL — primary role admin,
        // pivot rows for attendee + admin + superadmin.
        Role::firstOrCreate(['name' => 'superadmin'], ['description' => 'superadmin', 'isSystemRole' => true]);
        $user = $this->makeUser('admin');
        $user->roles()->syncWithoutDetaching([
            Role::where('name', 'attendee')->value('id'),
            Role::where('name', 'superadmin')->value('id'),
        ]);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertCreated()
            ->assertJsonPath('organizer.verificationStatus', 'unverified');

        $user->refresh();
        $this->assertSame('admin', $user->role);
        $this->assertTrue($user->isAdmin());
        $this->assertTrue($user->hasRoleRaw('organizer'));
        $this->assertSame(1, Organizer::where('user_id', $user->id)->count());
    }

    public function test_become_restores_soft_deleted_organizer_profile(): void
    {
        $user = $this->makeUser('attendee');
        // Shape left by DELETE /organizers/me/profile: anonymized,
        // soft-deleted, verification history still on the row.
        $organizer = Organizer::create([
            'user_id' => $user->id,
            'userId' => $user->id,
            'displayName' => 'Deleted organizer',
            'email' => null,
            'verificationStatus' => 'verified',
            'verified_at' => now(),
            'phone_verified_at' => now(),
            'bank_verified_at' => now(),
            'currency' => 'NGN',
            'isPublic' => false,
        ]);
        $organizer->delete();
        $this->assertNotNull(Organizer::withTrashed()->find($organizer->id)->deletedAt);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertCreated()
            ->assertJsonPath('organizer.id', $organizer->id);

        $this->assertSame(1, Organizer::withTrashed()->where('user_id', $user->id)->count());
        $restored = Organizer::find($organizer->id);
        $this->assertNull($restored->deletedAt);
        $this->assertSame($user->name, $restored->displayName);
        $this->assertSame($user->email, $restored->email);
        $this->assertSame('unverified', $restored->verificationStatus);
        $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
    }

    public function test_become_with_existing_profile_but_no_organizer_role(): void
    {
        [$user, $organizer] = $this->makeOrganizer([], 'attendee');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertOk()
            ->assertJsonPath('organizer.id', $organizer->id);

        $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
        $this->assertSame(1, Organizer::where('user_id', $user->id)->count());
    }

    public function test_become_when_organizer_role_row_missing(): void
    {
        Role::where('name', 'organizer')->delete();
        $user = $this->makeUser('attendee');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertCreated();

        $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
    }

    public function test_become_when_organizer_role_missing_and_roles_sequence_lags(): void
    {
        // Production 2026-12-27: organizer role absent + roles id
        // sequence behind max(id) (explicit-id seeding) made the
        // in-transaction firstOrCreate insert collide on the PK and
        // poison the Postgres transaction (25P02), 500ing every
        // become retry. Role creation must self-heal.
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres sequence behaviour.');
        }
        Role::where('name', 'organizer')->delete();
        $user = $this->makeUser('attendee');
        DB::statement("SELECT setval(pg_get_serial_sequence('roles', 'id'), 1, false)");

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertCreated();

        $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
        $this->assertNotNull(Role::where('name', 'organizer')->first());
    }

    public function test_become_retries_when_transaction_poisoned_by_lock_timeout(): void
    {
        // Production 2026-12-27 (second 500): 25P02 at the
        // hasRoleRaw() check inside the transaction — the
        // transaction was poisoned before that query (lock
        // wait/cancellation on the Neon pooler surfaces on the
        // next query). A held user-row lock + lock_timeout
        // reproduces the poisoned-attempt class: the first
        // attempt must not be user-visible, become retries and
        // succeeds once the lock clears.
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres lock behaviour.');
        }
        $user = $this->makeUser('admin');
        // Commit the RefreshDatabase transaction so a second
        // connection can see and lock the user row; clean up
        // manually afterwards.
        DB::commit();
        $cfg = config('database.connections.pgsql');
        $sql = "BEGIN; SELECT id FROM users WHERE id = '{$user->id}' FOR UPDATE; SELECT pg_sleep(1); COMMIT;";
        $env = array_merge(getenv(), ['PGPASSWORD' => (string) ($cfg['password'] ?? '')]);
        $proc = proc_open(
            ['psql', '-h', (string) $cfg['host'], '-p', (string) $cfg['port'],
             '-U', (string) $cfg['username'], '-d', (string) $cfg['database'],
             '-v', 'ON_ERROR_STOP=1', '-c', $sql],
            [['pipe', 'r'], ['pipe', 'w'], ['pipe', 'w']],
            $pipes, null, $env
        );
        $this->assertIsResource($proc);
        fclose($pipes[0]);
        usleep(300_000); // let the holder take the lock
        try {
            DB::statement("SET lock_timeout = '250ms'");
            $this->actingAs($user, 'sanctum')
                ->postJson('/api/organizers/become')
                ->assertCreated();
            $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
        } finally {
            DB::statement("SET lock_timeout = '0'");
            stream_get_contents($pipes[1]);
            stream_get_contents($pipes[2]);
            fclose($pipes[1]);
            fclose($pipes[2]);
            proc_close($proc);
            Organizer::withTrashed()->where('user_id', $user->id)->forceDelete();
            DB::table('role_user')->where('user_id', $user->id)->delete();
            DB::table('users')->where('id', $user->id)->delete();
        }
    }

public function test_become_not_blocked_by_held_user_row_lock(): void
    {
        // Fix4: become takes NO lockForUpdate. A concurrent request
        // holding the user row (the production contention shape)
        // must not queue become behind it.
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres lock behaviour.');
        }
        $user = $this->makeUser('admin');
        DB::commit();
        $cfg = config('database.connections.pgsql');
        $sql = "BEGIN; SELECT id FROM users WHERE id = '{$user->id}' FOR UPDATE; SELECT pg_sleep(3); COMMIT;";
        $env = array_merge(getenv(), ['PGPASSWORD' => (string) ($cfg['password'] ?? '')]);
        $proc = proc_open(
            ['psql', '-h', (string) $cfg['host'], '-p', (string) $cfg['port'],
             '-U', (string) $cfg['username'], '-d', (string) $cfg['database'],
             '-v', 'ON_ERROR_STOP=1', '-c', $sql],
            [['pipe', 'r'], ['pipe', 'w'], ['pipe', 'w']],
            $pipes, null, $env
        );
        $this->assertIsResource($proc);
        fclose($pipes[0]);
        usleep(300_000);
        try {
            $start = microtime(true);
            $this->actingAs($user, 'sanctum')
                ->postJson('/api/organizers/become')
                ->assertCreated();
            // FK KEY SHARE on the pivot/organizer inserts still
            // waits on a FOR UPDATE holder; the bounded
            // lock_timeout + retry must outlast it and succeed,
            // not 500. Holder sleeps 3s.
            $this->assertLessThan(6.0, microtime(true) - $start,
                'become did not outlast a held user-row lock');
            $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
        } finally {
            stream_get_contents($pipes[1]);
            stream_get_contents($pipes[2]);
            fclose($pipes[1]);
            fclose($pipes[2]);
            proc_close($proc);
            Organizer::withTrashed()->where('user_id', $user->id)->forceDelete();
            DB::table('role_user')->where('user_id', $user->id)->delete();
            DB::table('users')->where('id', $user->id)->delete();
        }
    }

    public function test_become_retries_past_speculative_pivot_insert_wait(): void
    {
        // Fix4 retry path: a concurrent become holding an
        // uncommitted role_user insert makes insertOrIgnore wait
        // (speculative insertion); SET LOCAL lock_timeout fails
        // the attempt fast (55P03) and the retry succeeds after
        // the holder commits — no 25P02 reaches the user.
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres lock behaviour.');
        }
        $user = $this->makeUser('admin');
        $role = \App\Models\Role::ensureByName('organizer', 'Organizer');
        DB::commit();
        $cfg = config('database.connections.pgsql');
        $sql = "BEGIN; INSERT INTO role_user (role_id, user_id) VALUES ({$role->id}, '{$user->id}'); SELECT pg_sleep(3); COMMIT;";
        $env = array_merge(getenv(), ['PGPASSWORD' => (string) ($cfg['password'] ?? '')]);
        $proc = proc_open(
            ['psql', '-h', (string) $cfg['host'], '-p', (string) $cfg['port'],
             '-U', (string) $cfg['username'], '-d', (string) $cfg['database'],
             '-v', 'ON_ERROR_STOP=1', '-c', $sql],
            [['pipe', 'r'], ['pipe', 'w'], ['pipe', 'w']],
            $pipes, null, $env
        );
        $this->assertIsResource($proc);
        fclose($pipes[0]);
        usleep(300_000);
        try {
            $this->actingAs($user, 'sanctum')
                ->postJson('/api/organizers/become')
                ->assertCreated();
            $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
            $this->assertSame(1, Organizer::withTrashed()->where('user_id', $user->id)->count());
        } finally {
            stream_get_contents($pipes[1]);
            stream_get_contents($pipes[2]);
            fclose($pipes[1]);
            fclose($pipes[2]);
            proc_close($proc);
            Organizer::withTrashed()->where('user_id', $user->id)->forceDelete();
            DB::table('role_user')->where('user_id', $user->id)->delete();
            DB::table('users')->where('id', $user->id)->delete();
        }
    }

    public function test_become_recovers_from_poisoned_outer_transaction(): void
    {
        // Fix5 (prod 2026-12-28): retries 3-5 all 25P02 and the
        // final error was on SET LOCAL, the first statement inside
        // become's transaction — the connection was ALREADY in an
        // aborted transaction before become began. Shape: an outer
        // transaction + a swallowed DB error (best-effort write)
        // poisons everything after it. Become must detect the
        // aborted outer state, clear it, and succeed.
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres aborted-transaction behaviour.');
        }
        $user = $this->makeUser('admin');
        DB::commit(); // leave RefreshDatabase txn; user row is real
        try {
            DB::beginTransaction();
            try {
                DB::statement('SELECT * FROM table_that_does_not_exist_xyz');
            } catch (\Throwable) {
                // Swallowed best-effort error — the poison.
            }
            $this->assertSame(1, DB::transactionLevel());

            $this->actingAs($user, 'sanctum')
                ->postJson('/api/organizers/become')
                ->assertCreated();
            $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
            $this->assertSame(1, Organizer::withTrashed()->where('user_id', $user->id)->count());
        } finally {
            while (DB::transactionLevel() > 0) {
                DB::rollBack();
            }
            Organizer::withTrashed()->where('user_id', $user->id)->forceDelete();
            DB::table('role_user')->where('user_id', $user->id)->delete();
            DB::table('users')->where('id', $user->id)->delete();
            DB::beginTransaction(); // restore RefreshDatabase level
        }
    }

    public function test_become_recovers_from_pooled_aborted_connection(): void
    {
        // Fix5 variant: Laravel thinks level 0 but the pooled
        // server connection is still inside an aborted transaction
        // (pooler leftover). Become must probe, clear, succeed.
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres aborted-transaction behaviour.');
        }
        $user = $this->makeUser('admin');
        DB::commit();
        try {
            $pdo = DB::connection()->getPdo();
            $pdo->exec('BEGIN');
            try {
                $pdo->exec('SELECT * FROM table_that_does_not_exist_xyz');
            } catch (\Throwable) {
            }
            $this->assertSame(0, DB::transactionLevel());

            $this->actingAs($user, 'sanctum')
                ->postJson('/api/organizers/become')
                ->assertCreated();
            $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
        } finally {
            try {
                DB::connection()->getPdo()->exec('ROLLBACK');
            } catch (\Throwable) {
            }
            while (DB::transactionLevel() > 0) {
                DB::rollBack();
            }
            Organizer::withTrashed()->where('user_id', $user->id)->forceDelete();
            DB::table('role_user')->where('user_id', $user->id)->delete();
            DB::table('users')->where('id', $user->id)->delete();
            DB::beginTransaction();
        }
    }

    public function test_become_after_onboarding_schema_self_heal_migration(): void
    {
        // Production schema divergence: role_user table and the
        // organizers.userId column missing. The corrective
        // migration must restore them (idempotently) and become
        // must then succeed.
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres schema divergence.');
        }
        $user = $this->makeUser('admin');
        \Illuminate\Support\Facades\Schema::drop('role_user');
        DB::statement(DB::connection()->getDriverName() === 'pgsql'
            ? 'ALTER TABLE organizers DROP COLUMN "userId"'
            : 'ALTER TABLE organizers DROP COLUMN userId');

        $migration = require database_path('migrations/2026_12_27_000005_ensure_onboarding_schema.php');
        $migration->up();
        $migration->up(); // idempotent rerun

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/become')
            ->assertCreated();
        $this->assertTrue($user->fresh()->hasRoleRaw('organizer'));
    }

    public function test_become_requires_authentication(): void
    {
        $this->postJson('/api/organizers/become')->assertUnauthorized();
        $this->getJson('/api/organizers/me/verification')->assertUnauthorized();
    }

    public function test_verification_status_payload_for_unverified(): void
    {
        [$user] = $this->makeOrganizer();

        $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizers/me/verification')
            ->assertOk()
            ->assertExactJson([
                'verificationStatus' => 'unverified',
                'tier' => 0,
                'tierLabel' => 'Tier 0 — Unverified',
                'phoneVerified' => false,
                'bankVerified' => false,
                'identityVerified' => false,
                'identityType' => null,
                'identityLast4' => null,
                'kycStatus' => 'not_started',
                'kybVerified' => false,
                'kybStatus' => 'not_started',
                'businessName' => null,
                'amlStatus' => 'not_screened',
                'amlScreenedAt' => null,
                'verifiedAt' => null,
                'salesCapMinor' => 50000000,
                'payoutLimitMinor' => 0,
                'currency' => 'NGN',
                'payoutEligible' => false,
                'payoutBlockReasons' => ['organizer_unverified'],
                'reasons' => ['phone_not_verified', 'bank_not_verified'],
                'nextStep' => 'Verify phone + bank account to reach Tier 1 and unlock payouts.',
            ]);
    }

    public function test_verification_status_requires_organizer_profile(): void
    {
        $user = $this->makeUser('attendee');
        $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizers/me/verification')
            ->assertForbidden();
    }

    // ---- phone OTP -------------------------------------------------

    public function test_phone_otp_request_and_confirm(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $code = null;
        $this->mockSms($code);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/phone/request', ['phone' => '0803 123 4567'])
            ->assertOk();
        $this->assertNotNull($code);

        // Wrong code: 422, still unverified.
        $wrong = $code === '000000' ? '111111' : '000000';
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/phone/confirm', [
                'phone' => '+2348031234567', 'code' => $wrong,
            ])->assertUnprocessable();
        $this->assertNull($organizer->fresh()->phone_verified_at);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/phone/confirm', [
                'phone' => '08031234567', 'code' => $code,
            ])
            ->assertOk()
            ->assertJsonPath('phoneVerified', true)
            ->assertJsonPath('verificationStatus', 'unverified'); // bank still missing

        $organizer->refresh();
        $this->assertSame('+2348031234567', $organizer->phone);
        $this->assertNotNull($organizer->phone_verified_at);
    }

    public function test_phone_otp_honest_501_when_sms_not_configured(): void
    {
        [$user] = $this->makeOrganizer();
        config(['ticket-delivery.sms.api_key' => null, 'ticket-delivery.sms.sender_id' => null]);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/phone/request', ['phone' => '08031234567'])
            ->assertStatus(501)
            ->assertJsonPath('error', 'sms_not_configured');
    }

    public function test_phone_change_after_verification_voids_phone_factor(): void
    {
        [$user, $organizer] = $this->makeOrganizer([
            'phone' => '+2348031234567',
            'phone_verified_at' => now(),
            'bank_verified_at' => now(),
            'verificationStatus' => 'verified',
            'verified_at' => now(),
        ]);

        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/organizers/me/update', ['phone' => '+2349000000000'])
            ->assertOk();

        $organizer->refresh();
        $this->assertNull($organizer->phone_verified_at);
        $this->assertSame('unverified', $organizer->verificationStatus);
        $this->assertNotNull($organizer->bank_verified_at); // bank factor retained
    }

    // ---- bank verification -----------------------------------------

    public function test_bank_match_records_masked_details_and_payout_method(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $this->mockBankResolve('BELLO, Adewale');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', [
                'gateway' => 'paystack',
                'bankCode' => '058',
                'accountNumber' => '0123456789',
                'accountName' => 'Adewale Bello', // order/case/punctuation-insensitive
            ])
            ->assertOk()
            ->assertJsonPath('bankVerified', true)
            ->assertJsonPath('verificationStatus', 'unverified'); // phone still missing

        $organizer->refresh();
        $this->assertSame('6789', $organizer->bank_account_last4);
        $this->assertSame('058', $organizer->bank_code);
        $this->assertSame('BELLO, Adewale', $organizer->bank_account_name);
        // Full account number never on the organizer row.
        $this->assertStringNotContainsString('0123456789', json_encode($organizer->getAttributes()));

        $method = OrganizerPayoutMethod::where('organizer_id', $organizer->id)->first();
        $this->assertNotNull($method);
        $this->assertTrue($method->is_default);
        $this->assertSame('verified', $method->verification_status);
        $this->assertSame('0123456789', $method->account_number); // encrypted at rest, decrypted by cast
        $this->assertStringNotContainsString(
            '0123456789',
            (string) DB::table('organizer_payout_methods')->where('id', $method->id)->value('account_number')
        );
    }

    public function test_bank_mismatch_is_422_with_no_state_change(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $this->mockBankResolve('Chidi Okafor');

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', [
                'gateway' => 'flutterwave',
                'bankCode' => '044',
                'accountNumber' => '0123456789',
                'accountName' => 'Adewale Bello',
            ])->assertUnprocessable();

        $organizer->refresh();
        $this->assertNull($organizer->bank_verified_at);
        $this->assertNull($organizer->bank_account_last4);
        $this->assertSame(0, OrganizerPayoutMethod::where('organizer_id', $organizer->id)->count());
    }

    public function test_second_factor_completion_flips_to_verified_both_orders(): void
    {
        // Bank first, then phone.
        [$user, $organizer] = $this->makeOrganizer();
        $this->mockBankResolve('Adewale Bello');
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', [
                'gateway' => 'flutterwave', 'bankCode' => '044',
                'accountNumber' => '0123456789', 'accountName' => 'Adewale Bello',
            ])->assertOk()->assertJsonPath('verificationStatus', 'unverified');

        $code = null;
        $this->mockSms($code);
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/phone/request', ['phone' => '08031234567'])
            ->assertOk();
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/phone/confirm', [
                'phone' => '08031234567', 'code' => $code,
            ])
            ->assertOk()
            ->assertJsonPath('verificationStatus', 'verified')
            ->assertJsonPath('payoutEligible', true)
            ->assertJsonPath('salesCapMinor', null)
            ->assertJsonPath('reasons', ['identity_not_verified'])
            ->assertJsonPath('tier', 1);

        $organizer->refresh();
        $this->assertNotNull($organizer->verified_at);
        $this->assertSame('phone_otp+bank_name_match', $organizer->verification_method);

        // Phone first, then bank.
        [$user2, $organizer2] = $this->makeOrganizer(['phone_verified_at' => now(), 'phone' => '+2348031234567']);
        $this->mockBankResolve('Adewale Bello');
        $this->actingAs($user2, 'sanctum')
            ->postJson('/api/organizers/me/verification/bank', [
                'gateway' => 'paystack', 'bankCode' => '058',
                'accountNumber' => '0123456789', 'accountName' => 'Adewale Bello',
            ])->assertOk()->assertJsonPath('verificationStatus', 'verified');
        $this->assertSame('verified', $organizer2->fresh()->verificationStatus);
    }

    public function test_name_match_rule(): void
    {
        $svc = app(OrganizerVerificationService::class);
        $this->assertTrue($svc->namesMatch('Adewale Bello', 'BELLO ADEWALE'));
        $this->assertTrue($svc->namesMatch('A. Bello', 'Adewale Bello'));
        $this->assertTrue($svc->namesMatch('Adewale Bello', 'Adewale Tunde Bello'));
        $this->assertFalse($svc->namesMatch('Bello', 'Adewale Bello')); // single shared surname
        $this->assertFalse($svc->namesMatch('Adewale Bello', 'Adewale Okafor'));
        $this->assertFalse($svc->namesMatch('', 'Adewale Bello'));
    }

    public function test_self_set_verification_status_via_profile_update_is_ignored(): void
    {
        [$user, $organizer] = $this->makeOrganizer();

        $this->actingAs($user, 'sanctum')
            ->patchJson('/api/organizers/me/update', [
                'displayName' => 'Renamed',
                'verificationStatus' => 'verified',
                'phone_verified_at' => now()->toDateTimeString(),
                'bank_verified_at' => now()->toDateTimeString(),
            ])->assertOk();

        $organizer->refresh();
        $this->assertSame('unverified', $organizer->verificationStatus);
        $this->assertNull($organizer->phone_verified_at);
        $this->assertNull($organizer->bank_verified_at);
    }

    // ---- Tier 0 first-publish gate ---------------------------------

    private function eventPayload(array $overrides = []): array
    {
        return array_merge([
            'title' => 'First Show',
            'description' => 'desc',
            'start_datetime' => now()->addDays(10)->toDateTimeString(),
            'end_datetime' => now()->addDays(10)->addHours(3)->toDateTimeString(),
            'venue_name' => 'Hall',
            'capacity' => 100,
            'status' => 'published',
            'ticket_tiers' => [['name' => 'Regular', 'price' => 5000, 'quantity' => 50]],
        ], $overrides);
    }

    public function test_unverified_first_publish_goes_to_pending_review_then_admin_approves(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $admin = $this->makeUser('admin');

        $response = $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/events', $this->eventPayload())
            ->assertCreated()
            ->assertJsonPath('data.status', 'pending_review')
            ->assertJsonPath('data.raw_status', 'pending_review');
        $eventId = $response->json('data.id');

        // Not publicly visible, not in public listing.
        $this->getJson('/api/events')->assertOk()
            ->assertJsonMissing(['id' => $eventId]);
        $this->assertSame(0, Event::publiclyVisible()->whereKey($eventId)->count());

        // Organizer can see it in their pending_review tab.
        $this->actingAs($user, 'sanctum')
            ->getJson('/api/organizer/events?status=pending_review')
            ->assertOk()
            ->assertJsonPath('data.0.id', $eventId);

        // Admin approves: published + first-publish marker set.
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/events/{$eventId}/approve", [])
            ->assertOk();
        $this->assertSame('published', Event::find($eventId)->status);
        $this->assertNotNull($organizer->fresh()->first_publish_approved_at);

        // Subsequent events publish freely even while unverified.
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/events', $this->eventPayload(['title' => 'Second Show']))
            ->assertCreated()
            ->assertJsonPath('data.status', 'live')
            ->assertJsonPath('data.raw_status', 'published');
    }

    public function test_admin_reject_review_returns_event_to_draft(): void
    {
        [$user] = $this->makeOrganizer();
        $admin = $this->makeUser('admin');
        $event = Event::factory()->create([
            'organizer_id' => Organizer::where('user_id', $user->id)->value('id'),
            'status' => 'pending_review',
        ]);

        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/events/{$event->id}/reject-review", ['reason' => 'Add venue details'])
            ->assertOk();
        $event->refresh();
        $this->assertSame('draft', $event->status);
        $this->assertSame('Add venue details', $event->moderation_reason);
        $this->assertDatabaseHas('audit_logs', ['action' => 'event_review_rejected']);

        // Non-admin cannot approve/reject.
        $this->actingAs($user, 'sanctum')
            ->postJson("/api/admin/events/{$event->id}/approve", [])
            ->assertForbidden();
    }

    public function test_verified_organizer_publishes_immediately(): void
    {
        [$user] = $this->makeOrganizer(['verificationStatus' => 'verified']);

        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/events', $this->eventPayload())
            ->assertCreated()
            ->assertJsonPath('data.raw_status', 'published');
    }

    public function test_draft_then_publish_via_update_is_gated(): void
    {
        [$user] = $this->makeOrganizer();
        $response = $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizer/events', $this->eventPayload(['status' => 'draft']))
            ->assertCreated();
        $eventId = $response->json('data.id');

        $this->actingAs($user, 'sanctum')
            ->patchJson("/api/organizer/events/{$eventId}", ['status' => 'published'])
            ->assertOk()
            ->assertJsonPath('data.raw_status', 'pending_review');
        $this->assertSame('pending_review', Event::find($eventId)->status);
    }

    // ---- sales cap --------------------------------------------------

    private function makeSellableTier(Organizer $organizer, float $price = 10000): TicketTier
    {
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id,
            'status' => 'published',
            'is_public' => true,
            'start_datetime' => now()->addDays(10),
            'end_datetime' => now()->addDays(10)->addHours(3),
        ]);

        return TicketTier::factory()->create([
            'event_id' => $event->id,
            'status' => 'published',
            'is_active' => true,
            'is_visible' => true,
            'quantity' => 1000,
            'sold_count' => 0,
            'price' => $price,
            'currency' => 'NGN',
            'min_purchase' => 1,
        ]);
    }

    public function test_sales_cap_blocks_checkout_at_cap_and_allows_below(): void
    {
        config(['organizer.unverified_sales_cap_minor' => 50000000]); // ₦500k
        [, $organizer] = $this->makeOrganizer(['first_publish_approved_at' => now()]);
        $tier = $this->makeSellableTier($organizer, 10000);
        $buyer = $this->makeUser('attendee');

        // Existing gross ₦495,000 (paid).
        Order::factory()->create([
            'event_id' => $tier->event_id,
            'status' => 'completed',
            'total_amount' => 495000,
            'currency' => 'NGN',
        ]);

        $paystack = Mockery::mock(PaystackService::class);
        $paystack->shouldReceive('initializeTransaction')->andReturn([
            'authorization_url' => 'https://paystack.example/pay',
            'access_code' => 'ac', 'reference' => 'gw-ref',
        ]);
        $this->app->instance(PaystackService::class, $paystack);

        // ₦10,000 order would take gross to ₦505,000 > cap: blocked.
        $this->actingAs($buyer, 'sanctum')
            ->postJson('/api/checkout/create-payment-intent', [
                'event_id' => $tier->event_id,
                'gateway' => 'paystack',
                'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
            ])
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['sales_cap']);
        $this->assertSame(1, Order::count()); // no new order created

        // Verified organizer: same gross, checkout proceeds.
        $organizer->forceFill(['verificationStatus' => 'verified'])->save();
        $this->actingAs($buyer, 'sanctum')
            ->postJson('/api/checkout/create-payment-intent', [
                'event_id' => $tier->event_id,
                'gateway' => 'paystack',
                'items' => [['ticket_tier_id' => $tier->id, 'quantity' => 1]],
            ])->assertOk();
        $this->assertSame(2, Order::count());
    }

    // ---- payout gates ----------------------------------------------

    private function settlementFixture(Organizer $organizer): array
    {
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        SettlementPolicy::factory()->create([
            'organizer_id' => $organizer->id,
            'payout_hold_days' => 0,
            'minimum_payout_threshold' => '1000.00',
        ]);
        $order = Order::factory()->create([
            'event_id' => $event->id,
            'status' => 'completed',
            'total_amount' => '100000.00',
            'currency' => 'NGN',
        ]);
        DB::table('orders')->where('id', $order->id)
            ->update(['created_at' => '2026-12-03 10:00:00', 'updated_at' => '2026-12-03 10:00:00']);

        return [Carbon::parse('2026-12-01')->startOfDay(), Carbon::parse('2026-12-07')->endOfDay()];
    }

    public function test_settlement_generation_skipped_while_unverified_and_fraud_held(): void
    {
        [, $organizer] = $this->makeOrganizer();
        [$start, $end] = $this->settlementFixture($organizer);

        $result = app(SettlementService::class)->generateForOrganizer($organizer, $start, $end);
        $this->assertFalse($result['created']);
        $this->assertSame('organizer_unverified', $result['skipped_reason']);
        $this->assertSame(0, Payout::count());

        // Verified but fraud-held: still blocked, distinct reason.
        $organizer->forceFill(['verificationStatus' => 'verified', 'fraud_hold' => true])->save();
        $result = app(SettlementService::class)->generateForOrganizer($organizer->fresh(), $start, $end);
        $this->assertFalse($result['created']);
        $this->assertSame('organizer_fraud_hold', $result['skipped_reason']);
        $this->assertSame(0, Payout::count());

        // Cleared + verified: generation proceeds, earnings not lost.
        $organizer->forceFill(['fraud_hold' => false])->save();
        $result = app(SettlementService::class)->generateForOrganizer($organizer->fresh(), $start, $end);
        $this->assertTrue($result['created']);
    }

    public function test_payout_dispatch_blocked_while_unverified(): void
    {
        [, $organizer] = $this->makeOrganizer([
            'paystack_connect_status' => 'enabled',
            'paystack_subaccount_code' => 'SUB_test',
        ]);
        OrganizerPayoutMethod::create([
            'organizer_id' => $organizer->id,
            'bank_code' => '058', 'account_number' => '0123456789',
            'account_name' => 'Adewale Bello', 'is_default' => true,
            'verification_status' => 'verified', 'verified_at' => now(),
        ]);
        $payout = Payout::factory()->approved()->create(['organizer_id' => $organizer->id]);

        try {
            app(PayoutTransferService::class)->process($payout);
            $this->fail('Expected unverified payout dispatch to be blocked');
        } catch (\RuntimeException $e) {
            $this->assertStringContainsString('organizer_unverified', $e->getMessage());
        }
        // Blocked pre-claim: still approved, no retry burned.
        $this->assertSame('approved', $payout->fresh()->status->value);
        $this->assertDatabaseHas('audit_logs', ['action' => 'payout.blocked']);

        // Direct gate check, fraud override does not bypass tier.
        $this->expectException(\RuntimeException::class);
        app(PayoutService::class)->assertTransferAllowed($organizer, 'paystack', fraudOverride: true);
    }

    // ---- admin console ----------------------------------------------

    public function test_admin_list_revoke_and_fraud_hold_with_audit(): void
    {
        [, $organizer] = $this->makeOrganizer([
            'verificationStatus' => 'verified',
            'phone_verified_at' => now(),
            'bank_verified_at' => now(),
            'verified_at' => now(),
            'verification_method' => 'phone_otp+bank_name_match',
            'bank_account_last4' => '6789',
        ]);
        $admin = $this->makeUser('admin');
        $attendee = $this->makeUser('attendee');

        $this->actingAs($attendee, 'sanctum')
            ->getJson('/api/admin/organizers')->assertForbidden();

        $this->actingAs($admin, 'sanctum')
            ->getJson('/api/admin/organizers?verificationStatus=verified&search='.urlencode(substr($organizer->displayName, 0, 4)))
            ->assertOk()
            ->assertJsonPath('data.0.id', $organizer->id)
            ->assertJsonPath('data.0.fraud_hold', false)
            ->assertJsonPath('data.0.payoutEligible', true);

        // Fraud hold: immediate, single admin, reason required.
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification", [
                'action' => 'fraud_hold',
            ])->assertUnprocessable();
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification", [
                'action' => 'fraud_hold', 'reason' => 'Chargeback pattern',
            ])
            ->assertOk()
            ->assertJsonPath('organizer.fraud_hold', true)
            ->assertJsonPath('organizer.payoutEligible', false);
        $this->assertDatabaseHas('audit_logs', ['action' => 'organizer.verification_fraud_hold']);

        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification", [
                'action' => 'clear_fraud_hold', 'reason' => 'Cleared after review',
            ])->assertOk()->assertJsonPath('organizer.fraud_hold', false);

        // Revoke: tier + both factors reset.
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification", [
                'action' => 'revoke', 'reason' => 'Bank account closed',
            ])
            ->assertOk()
            ->assertJsonPath('organizer.verificationStatus', 'unverified')
            ->assertJsonPath('organizer.phoneVerified', false)
            ->assertJsonPath('organizer.bankVerified', false);
        $organizer->refresh();
        $this->assertNull($organizer->verified_at);
        $this->assertNull($organizer->bank_account_last4);
        $this->assertDatabaseHas('audit_logs', ['action' => 'organizer.verification_revoke']);
        $this->assertDatabaseHas('audit_logs', ['action' => 'organizer.verification_clear_fraud_hold']);
    }

    public function test_become_pivot_failure_surfaces_primary_and_recovers(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres-only primary-error shape.');
        }
        // Fix6: prod role_user insert reported 25P02 every attempt
        // inside an explicit transaction with lock/statement
        // timeouts, masking the primary. Autocommit statements
        // must surface the PRIMARY sqlstate, keep partial progress
        // (organizer created), and recover idempotently on retry.
        $user = $this->makeUser();
        DB::commit(); // leave RefreshDatabase txn; rows are real
        DB::statement('ALTER TABLE role_user ADD COLUMN tenant_id bigint NOT NULL DEFAULT 1');
        DB::statement('ALTER TABLE role_user ALTER COLUMN tenant_id DROP DEFAULT');
        try {
            $this->actingAs($user, 'sanctum')
                ->postJson('/api/organizers/become')
                ->assertStatus(500);
            // Organizer-first autocommit: profile persisted despite
            // pivot failure; no explicit transaction to roll back.
            $this->assertDatabaseHas('organizers', ['user_id' => $user->id]);
            DB::statement('ALTER TABLE role_user DROP COLUMN tenant_id');
            // Retry completes the sequence: replay 200, pivot present.
            $this->actingAs($user, 'sanctum')
                ->postJson('/api/organizers/become')->assertOk();
            $this->assertDatabaseHas('role_user', [
                'role_id' => Role::where('name', 'organizer')->value('id'),
                'user_id' => $user->id,
            ]);
        } finally {
            try {
                DB::statement('ALTER TABLE role_user DROP COLUMN IF EXISTS tenant_id');
            } catch (\Throwable) {
            }
            while (DB::transactionLevel() > 0) {
                DB::rollBack();
            }
            Organizer::withTrashed()->where('user_id', $user->id)->forceDelete();
            DB::table('role_user')->where('user_id', $user->id)->delete();
            DB::table('users')->where('id', $user->id)->delete();
            DB::beginTransaction(); // restore RefreshDatabase level
        }
    }
}

<?php

namespace Tests\Feature;

use App\Console\Commands\PruneOrphanAvatars;
use App\Features\admin\Models\AdminSettings;
use App\Features\admin\Support\EventCancellationRequiresApprovalException;
use App\Features\admin\Support\EventCancellationService;
use App\Features\admin\Support\PlatformSettings;
use App\Features\Checkout\Models\Order;
use App\Features\Compliance\Services\ComplianceReportService;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payouts\Models\Payout;
use App\Features\Pricing\Models\PricingWindow;
use App\Features\Pricing\Services\EffectivePricingService;
use App\Features\Ticketing\Services\TicketTierService;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\Session;
use App\Models\TicketTier;
use App\Models\User;
use Database\Seeders\AdminSettingsSeeder;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Mockery;
use Tests\TestCase;

/**
 * Regression tests for security-audit findings #91-105
 * (FINAL-REPORT 2026-12-30). #91-94 are frontend, covered in
 * frontend/src/lib/__tests__/securityAudit91_94.test.ts.
 */
class SecurityAudit20261230Findings91To105Test extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'superadmin', 'organizer', 'attendee', 'venue_staff'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
    }

    private function makeUser(string $role = 'attendee', array $attrs = []): User
    {
        $user = User::factory()->create(array_merge([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ], $attrs));
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user->fresh();
    }

    private function makeOrganizer(): array
    {
        $user = $this->makeUser('organizer');
        $organizer = Organizer::factory()->create([
            'user_id' => $user->id, 'userId' => $user->id,
            'displayName' => 'Amaka Events', 'isPublic' => true,
        ]);

        return [$user, $organizer];
    }

    // ---- #95 orphan avatar prune --------------------------------

    public function test_95_avatar_path_normalization(): void
    {
        $this->assertSame('avatars/my photo.jpg',
            PruneOrphanAvatars::normalizeAvatarPath('https://cdn.example.com/storage/avatars/my%20photo.jpg?v=2'));
        $this->assertSame('avatars/a.jpg',
            PruneOrphanAvatars::normalizeAvatarPath('/storage//avatars//a.jpg'));
        $this->assertSame('avatars/a.jpg',
            PruneOrphanAvatars::normalizeAvatarPath('avatars/a.jpg'));
        $this->assertNull(PruneOrphanAvatars::normalizeAvatarPath('https://x.test/myavatars/a.jpg'));
        $this->assertNull(PruneOrphanAvatars::normalizeAvatarPath('avatars/../secret.txt'));
        $this->assertNull(PruneOrphanAvatars::normalizeAvatarPath(null));
    }

    public function test_95_prune_keeps_encoded_referenced_and_young_files(): void
    {
        Storage::fake('public');
        config(['filesystems.disks.s3.key' => null, 'filesystems.disks.s3.bucket' => null]);
        [, $organizer] = $this->makeOrganizer();
        $organizer->forceFill([
            'avatarUrl' => 'https://cdn.example.com/storage/avatars/my%20photo.jpg',
        ])->save();

        Storage::disk('public')->put('avatars/my photo.jpg', 'x');
        Storage::disk('public')->put('avatars/orphan-old.jpg', 'x');
        Storage::disk('public')->put('avatars/orphan-young.jpg', 'x');
        $old = now()->subDays(30)->timestamp;
        touch(Storage::disk('public')->path('avatars/my photo.jpg'), $old);
        touch(Storage::disk('public')->path('avatars/orphan-old.jpg'), $old);

        $this->assertSame(0, Artisan::call('organizer:prune-orphan-avatars'));

        Storage::disk('public')->assertExists('avatars/my photo.jpg');
        Storage::disk('public')->assertMissing('avatars/orphan-old.jpg');
        Storage::disk('public')->assertExists('avatars/orphan-young.jpg');
    }

    public function test_95_prune_skips_file_when_age_check_fails(): void
    {
        config(['filesystems.disks.s3.key' => null, 'filesystems.disks.s3.bucket' => null]);
        $disk = Mockery::mock(\Illuminate\Contracts\Filesystem\Filesystem::class);
        $disk->shouldReceive('allFiles')->with('avatars')->andReturn(['avatars/mystery.jpg']);
        $disk->shouldReceive('lastModified')->andThrow(new \RuntimeException('storage down'));
        $disk->shouldNotReceive('delete');
        Storage::shouldReceive('disk')->with('public')->andReturn($disk);

        $this->assertSame(0, Artisan::call('organizer:prune-orphan-avatars'));
    }

    // ---- #96 compliance report caps ------------------------------

    public function test_96_report_row_cap_truncates_and_batch_is_clamped(): void
    {
        Storage::fake('local');
        config([
            'compliance.reports.max_rows' => 2,
            'compliance.reports.max_batch_size' => 5,
        ]);
        User::factory()->count(3)->create();

        $result = app(ComplianceReportService::class)->generate('user_access', [
            'batch_size' => 100000,
            'unknown_filter' => 'drop-me',
        ]);

        $this->assertSame(2, $result['summary']['processed']);
        $this->assertTrue($result['summary']['truncated']);
        $this->assertSame(5, ComplianceReportService::maxBatchSize());
    }

    public function test_96_schedule_filters_are_whitelisted_and_bounded(): void
    {
        $admin = $this->makeUser('admin');

        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/compliance/reports/schedules', [
                'report_code' => 'user_access',
                'frequency' => 'daily',
                'filters' => ['batch_size' => 100000],
            ])->assertStatus(422);

        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/compliance/reports/schedules', [
                'report_code' => 'user_access',
                'frequency' => 'daily',
                'filters' => ['evil' => 'x'],
            ])->assertStatus(422);
    }

    // ---- #97 profile deletion blockers ---------------------------

    public function test_97_failed_payout_blocks_profile_deletion(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        Payout::factory()->create(['organizer_id' => $organizer->id, 'status' => 'failed']);

        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertStatus(409)
            ->assertJsonPath('blockers.pending_payouts', 1);
        $this->assertNull(DB::table('organizers')->where('id', $organizer->id)->value('deletedAt'));
    }

    public function test_97_unsettled_paid_order_blocks_but_consumed_order_does_not(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->subDays(10), 'end_datetime' => now()->subDays(10)->addHours(3),
        ]);
        $buyer = $this->makeUser();
        $order = Order::create([
            'user_id' => $buyer->id, 'event_id' => $event->id,
            'total_amount' => 5000, 'subtotal' => 5000, 'currency' => 'NGN',
            'status' => 'completed', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_'.Str::uuid(),
        ]);

        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertStatus(409)
            ->assertJsonPath('blockers.unsettled_orders', 1);

        // Once a settlement consumes the order it no longer blocks.
        $payout = Payout::factory()->create(['organizer_id' => $organizer->id, 'status' => 'completed']);
        DB::table('settlement_consumptions')->insert([
            'id' => (string) Str::uuid(),
            'payout_id' => (string) $payout->id,
            'organizer_id' => $organizer->id,
            'kind' => 'order',
            'order_id' => (string) $order->id,
            'amount' => 5000,
            'currency' => 'NGN',
            'created_at' => now(), 'updated_at' => now(),
        ]);

        $this->actingAs($user, 'sanctum')
            ->deleteJson('/api/organizers/me/profile', ['confirmation' => 'DELETE'])
            ->assertOk();
        $this->assertNotNull(DB::table('organizers')->where('id', $organizer->id)->value('deletedAt'));
        $this->assertSame('Deleted organizer',
            DB::table('organizers')->where('id', $organizer->id)->value('displayName'));
    }

    // ---- #98 Flutterwave refund reconciliation --------------------

    public function test_98_flutterwave_refund_match_is_exact_token_and_transaction_bound(): void
    {
        Http::fake([
            'https://api.flutterwave.com/v3/refunds*' => Http::sequence()
                ->push([
                    'status' => 'success',
                    'data' => [
                        // Substring trap: rfnd-1 inside rfnd-12.
                        ['id' => 1, 'transaction_id' => 999, 'amount_refunded' => 5000,
                            'status' => 'completed', 'comment' => 'rfnd-12 other refund'],
                        // Exact token but no transaction binding.
                        ['id' => 2, 'transaction_id' => '', 'amount_refunded' => 5000,
                            'status' => 'completed', 'comment' => 'rfnd-1 mine'],
                        // Exact token, wrong transaction.
                        ['id' => 3, 'transaction_id' => 555, 'amount_refunded' => 5000,
                            'status' => 'completed', 'comment' => 'rfnd-1 mine'],
                    ],
                ], 200)
                ->push([
                    'status' => 'success',
                    'data' => [[
                        'id' => 4, 'transaction_id' => 999, 'amount_refunded' => 5000,
                        'status' => 'completed', 'comment' => 'rfnd-1 customer request',
                    ]],
                ], 200),
        ]);
        $flutterwave = new FlutterwaveService('pk', 'sk', '', 'https://api.flutterwave.com/v3', 'hash');
        $this->assertNull($flutterwave->findRefundByReference('999', 'rfnd-1'));
        $found = $flutterwave->findRefundByReference('999', 'rfnd-1');
        $this->assertSame(4, $found['id']);
    }

    // ---- #99 pricing-window re-reserve claim -----------------------

    public function test_99_rereserve_does_not_double_count_quantity(): void
    {
        $buyer = $this->makeUser();
        $event = Event::factory()->create(['status' => 'published']);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published',
            'quantity' => 100, 'sold_count' => 0, 'price' => 1000,
        ]);
        $window = PricingWindow::factory()->create([
            'event_id' => $event->id, 'ticket_category_id' => $tier->id,
            'quantity_limit' => 10, 'quantity_sold' => 0,
        ]);
        // PricingWindow tier link column may differ; ensure resolve
        // path is not needed — reReserve reads the item's window id.
        $order = Order::create([
            'user_id' => $buyer->id, 'event_id' => $event->id,
            'total_amount' => 2000, 'subtotal' => 2000, 'currency' => 'NGN',
            'status' => 'expired', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_'.Str::uuid(),
        ]);
        $item = $order->items()->create([
            'ticket_tier_id' => $tier->id, 'quantity' => 2, 'unit_price' => 1000,
            'pricing_window_id' => $window->id, 'pricing_window_reserved' => false,
            'inventory_reserved' => false,
        ]);

        $pricing = app(EffectivePricingService::class);
        $this->assertTrue($pricing->reReserveOrder($order));
        $this->assertSame(2, (int) $window->fresh()->quantity_sold);
        $this->assertTrue((bool) $item->fresh()->pricing_window_reserved);

        // Second (concurrent-duplicate) run: nothing unreserved,
        // quantity must not move again.
        $this->assertTrue($pricing->reReserveOrder($order));
        $this->assertSame(2, (int) $window->fresh()->quantity_sold);
    }

    // ---- #100 pendingSync per_page cap -----------------------------

    public function test_100_pending_sync_per_page_cap_applies(): void
    {
        $staff = $this->makeUser('venue_staff');
        $event = Event::factory()->create(['status' => 'published']);

        $this->actingAs($staff, 'sanctum')
            ->getJson("/api/venue/check-in/pending-sync?event_id={$event->id}&per_page=501")
            ->assertStatus(422)
            ->assertJsonValidationErrors('per_page');
    }

    // ---- #101 tier sync compensation ------------------------------

    public function test_101_tier_sync_failure_preserves_concurrent_sold_count(): void
    {
        $event = Event::factory()->create(['status' => 'published']);
        $tierA = TicketTier::factory()->create([
            'event_id' => $event->id, 'name' => 'GA', 'price' => 1000,
            'quantity' => 100, 'sold_count' => 5, 'status' => 'published',
        ]);
        $tierB = TicketTier::factory()->create([
            'event_id' => $event->id, 'name' => 'VIP', 'price' => 2000,
            'quantity' => 100, 'sold_count' => 0, 'status' => 'published',
        ]);

        // Simulate a checkout incrementing sold_count while the sync
        // runs: fires when tier A is updated by the sync.
        $fired = false;
        TicketTier::updated(function (TicketTier $tier) use ($tierA, &$fired) {
            if (! $fired && $tier->id === $tierA->id) {
                $fired = true;
                DB::table('ticket_tiers')->where('id', $tierA->id)
                    ->increment('sold_count', 3);
            }
        });

        try {
            app(TicketTierService::class)->syncTiers($event->id, [
                ['id' => $tierA->id, 'name' => 'GA renamed', 'price' => 1000, 'quantity' => 100],
                // Invalid: early bird must be below price — fails
                // after tier A was already written.
                ['id' => $tierB->id, 'name' => 'VIP', 'price' => 2000, 'quantity' => 100,
                    'early_bird_price' => 2500, 'early_bird_end_date' => now()->addDay()->toIso8601String()],
            ]);
            $this->fail('sync should have thrown');
        } catch (\Illuminate\Validation\ValidationException) {
            // expected
        }

        $freshA = $tierA->fresh();
        $this->assertSame(8, (int) $freshA->sold_count, 'concurrent checkout increment survives compensation');
        $this->assertSame('GA', $freshA->name, 'sync rename is rolled back');
    }

    // ---- #102 cancellation maker-checker race ---------------------

    public function test_102_cancel_with_paid_sales_requires_approval_execution(): void
    {
        Queue::fake();
        $admin = $this->makeUser('admin');
        $event = Event::factory()->create(['status' => 'published']);
        $buyer = $this->makeUser();
        Order::create([
            'user_id' => $buyer->id, 'event_id' => $event->id,
            'total_amount' => 5000, 'subtotal' => 5000, 'currency' => 'NGN',
            'status' => 'completed', 'payment_gateway' => 'paystack',
            'payment_intent_id' => 'pi_'.Str::uuid(),
        ]);

        try {
            app(EventCancellationService::class)->cancel($event, 'Venue closed', $admin);
            $this->fail('unapproved cancellation with paid sales must abort');
        } catch (EventCancellationRequiresApprovalException) {
            // expected
        }
        $this->assertNotSame('cancelled', $event->fresh()->status);

        $result = app(EventCancellationService::class)
            ->cancel($event, 'Venue closed', $admin, approvalExecuted: true);
        $this->assertSame('cancelled', $event->fresh()->status);
        $this->assertArrayHasKey('refunds_queued', $result);
    }

    // ---- #103 organizer update compensation ------------------------

    public function test_103_failed_event_update_restores_only_own_fields(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'title' => 'Original Title', 'description' => 'Original description',
            'start_datetime' => now()->addDays(10), 'end_datetime' => now()->addDays(10)->addHours(4),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'name' => 'GA', 'price' => 1000,
            'quantity' => 100, 'sold_count' => 5, 'status' => 'published',
        ]);

        // Concurrent admin edit landing while our update runs.
        $fired = false;
        Event::updated(function (Event $e) use ($event, &$fired) {
            if (! $fired && $e->id === $event->id) {
                $fired = true;
                DB::table('events')->where('id', $event->id)
                    ->update(['description' => 'Admin concurrent edit']);
            }
        });

        $this->actingAs($user, 'sanctum')
            ->patchJson("/api/organizer/events/{$event->id}", [
                'title' => 'Organizer New Title',
                // Quantity below sold_count fails inside tier sync,
                // after the event row was already updated.
                'ticket_tiers' => [[
                    'id' => $tier->id, 'name' => 'GA', 'price' => 1000, 'quantity' => 2,
                ]],
            ])->assertStatus(422);

        $fresh = $event->fresh();
        $this->assertSame('Original Title', $fresh->title, 'own field rolled back');
        $this->assertSame('Admin concurrent edit', $fresh->description,
            'concurrent change not overwritten by compensation');
    }

    // ---- #104 event destroy guard ---------------------------------

    public function test_104_destroy_refused_with_sales_and_allowed_without(): void
    {
        [$user, $organizer] = $this->makeOrganizer();
        $soldEvent = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
        ]);
        TicketTier::factory()->create([
            'event_id' => $soldEvent->id, 'quantity' => 100, 'sold_count' => 1,
        ]);

        $this->actingAs($user, 'sanctum')
            ->deleteJson("/api/organizer/events/{$soldEvent->id}")
            ->assertStatus(422);
        $this->assertNull(DB::table('events')->where('id', $soldEvent->id)->value('deleted_at'));

        $cleanEvent = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'draft',
        ]);
        $this->actingAs($user, 'sanctum')
            ->deleteJson("/api/organizer/events/{$cleanEvent->id}")
            ->assertStatus(204);
        $this->assertNotNull(DB::table('events')->where('id', $cleanEvent->id)->value('deleted_at'));
    }

    // ---- #105 maintenance bypass eligibility ------------------------

    public function test_105_maintenance_bypass_rejects_stale_admin_credentials(): void
    {
        (new AdminSettingsSeeder)->run();
        AdminSettings::byKey('platform.maintenance_mode')->first()
            ->forceFill(['setting_value' => true])->save();
        PlatformSettings::forget('platform.maintenance_mode');

        $admin = $this->makeUser('admin');

        // Scoped PAT: no bypass.
        $scoped = $admin->createToken('scoped', ['read'])->plainTextToken;
        $this->withHeader('Authorization', 'Bearer '.$scoped)
            ->getJson('/api/events')->assertStatus(503);

        // Unscoped PAT: bypass.
        $full = $admin->createToken('full', ['*'])->plainTextToken;
        $this->withHeader('Authorization', 'Bearer '.$full)
            ->getJson('/api/events')->assertOk();

        // Idle-expired custom session: no bypass.
        $idlePlain = Str::random(64);
        Session::create([
            'userId' => $admin->id,
            'token' => hash('sha256', $idlePlain),
            'expiresAt' => now()->addDay(),
            'createdAt' => now()->subHours(3),
            'lastActivityAt' => now()->subHours(3),
        ]);
        $this->withHeader('Authorization', 'Bearer '.$idlePlain)
            ->getJson('/api/events')->assertStatus(503);

        // Fresh custom session: bypass.
        $freshPlain = Str::random(64);
        Session::create([
            'userId' => $admin->id,
            'token' => hash('sha256', $freshPlain),
            'expiresAt' => now()->addDay(),
            'createdAt' => now(),
            'lastActivityAt' => now(),
        ]);
        $this->withHeader('Authorization', 'Bearer '.$freshPlain)
            ->getJson('/api/events')->assertOk();

        // Must-change-password admin: no general bypass.
        $mustChange = $this->makeUser('admin', ['must_change_password' => true]);
        $mcToken = $mustChange->createToken('full', ['*'])->plainTextToken;
        $this->withHeader('Authorization', 'Bearer '.$mcToken)
            ->getJson('/api/events')->assertStatus(503);
    }
}

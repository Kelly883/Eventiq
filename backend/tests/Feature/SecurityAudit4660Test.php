<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Order;
use App\Features\Checkout\Models\Ticket;
use App\Features\OrganizerOnboarding\Models\OrganizerVerificationCheck;
use App\Features\OrganizerOnboarding\Services\OrganizerKycService;
use App\Features\Payment\Models\PaymentMethod;
use App\Features\Payment\Services\FlutterwaveService;
use App\Features\Payment\Services\PaystackService;
use App\Features\Payouts\Models\Payout;
use App\Features\Payouts\Models\SettlementConsumption;
use App\Features\Payouts\Services\PayoutSummaryService;
use App\Features\Payouts\Services\SettlementService;
use App\Features\Pricing\Models\PricingWindow;
use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Laravel\Sanctum\Sanctum;
use Tests\TestCase;

/** Regression tests for security audit 2026-12-30 findings #46-#60. */
class SecurityAudit4660Test extends TestCase
{
    use RefreshDatabase;

    private function organizerUser(array $organizerAttrs = []): array
    {
        $role = Role::firstOrCreate(['name' => 'organizer'], ['description' => 'Organizer']);
        $user = User::factory()->create();
        $user->roles()->attach($role);
        $organizer = Organizer::factory()->create(array_merge([
            'user_id' => $user->id, 'userId' => $user->id,
        ], $organizerAttrs));

        return [$user, $organizer];
    }

    // #46 calendar summary aggregates in SQL and still counts correctly.
    public function test_calendar_summary_counts_events_per_local_date(): void
    {
        $day = now()->addDays(3)->startOfDay();
        foreach ([10, 18] as $hour) {
            Event::factory()->create([
                'status' => 'published', 'is_public' => true,
                'start_datetime' => $day->copy()->addHours($hour),
                'end_datetime' => $day->copy()->addHours($hour + 2),
                'capacity' => 100,
            ]);
        }
        $date = $day->toDateString();
        $response = $this->getJson("/api/events/public/calendar/range?start_date={$date}&end_date={$date}&timezone=UTC");
        $response->assertOk();
        $summary = collect($response->json('data.summary'))->firstWhere('event_date', $date);
        $this->assertNotNull($summary);
        $this->assertSame(2, $summary['total_events']);
        $this->assertSame(200, $summary['published_capacity']);
    }

    private function deviceFor(User $user, bool $offlineEnabled = true): array
    {
        $token = strtolower(bin2hex(random_bytes(32)));
        $response = $this->actingAs($user, 'sanctum')->postJson('/api/notifications/device-tokens', [
            'token' => $token, 'provider' => 'offline', 'device_type' => 'web',
            'offline_enabled' => true,
        ])->assertCreated();
        if (! $offlineEnabled) {
            PushNotificationDevice::where('user_id', $user->id)->update(['offline_enabled' => false]);
        }

        return [$token, $response->json('data.deviceSecret')];
    }

    // #47 payload schema/size bounds + #48 offline_enabled revocation.
    public function test_offline_enqueue_bounds_payload_and_honours_revocation(): void
    {
        [$user, $organizer] = $this->organizerUser();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addHours(2), 'end_datetime' => now()->addHours(5),
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);
        $ticket = Ticket::factory()->create([
            'event_id' => $event->id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
        ]);
        [$token, $secret] = $this->deviceFor($user);
        $headers = ['X-Device-Token' => $token, 'X-Device-Secret' => $secret];
        $base = [
            'client_id' => $token, 'op_type' => 'check_in',
            'entity_id' => $ticket->id, 'client_mutation_id' => 'mut-46',
        ];

        // Nested junk payload rejected.
        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/enqueue', $base + [
            'payload' => ['ticket_id' => $ticket->id, 'junk' => ['a' => ['b' => str_repeat('x', 5000)]]],
        ], $headers)->assertStatus(422);
        // Oversized client_context rejected.
        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/enqueue', $base + [
            'payload' => ['ticket_id' => $ticket->id],
            'client_context' => ['blob' => str_repeat('y', 3000)],
        ], $headers)->assertStatus(422);
        // Valid payload accepted.
        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/enqueue', $base + [
            'payload' => ['ticket_id' => $ticket->id, 'event_id' => $event->id,
                'scanned_at' => now()->toIso8601String()],
        ], $headers)->assertOk();

        // Revoked device: enqueue and apply-due both 403.
        PushNotificationDevice::where('user_id', $user->id)->update(['offline_enabled' => false]);
        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/enqueue',
            array_merge($base, ['client_mutation_id' => 'mut-47',
                'payload' => ['ticket_id' => $ticket->id]]), $headers)
            ->assertStatus(403)->assertJsonPath('reason', 'offline_disabled');
        $this->actingAs($user, 'sanctum')->postJson('/api/offline-sync/apply-due', [], $headers)
            ->assertStatus(403);
        $this->assertNull($ticket->fresh()->checked_in_at);
    }

    // #49 deleted ids page bounded by per_page with overflow signal.
    public function test_offline_sync_deleted_ids_are_paged(): void
    {
        [$user, $organizer] = $this->organizerUser();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published',
            'start_datetime' => now()->addHours(2), 'end_datetime' => now()->addHours(5),
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);
        for ($i = 0; $i < 5; $i++) {
            Ticket::factory()->create([
                'event_id' => $event->id, 'ticket_tier_id' => $tier->id, 'status' => 'void',
            ]);
        }
        [$token, $secret] = $this->deviceFor($user);
        $headers = ['X-Device-Token' => $token, 'X-Device-Secret' => $secret];

        $first = $this->actingAs($user, 'sanctum')
            ->getJson('/api/offline-sync/tickets?per_page=2', $headers)->assertOk();
        $this->assertCount(2, $first->json('data.deletedTicketIds'));
        $this->assertTrue($first->json('data.deletedHasMore'));
        $this->assertTrue($first->json('data.hasMore'));
        $cursor = $first->json('data.nextCursor');
        $this->assertNotNull($cursor);

        $seen = $first->json('data.deletedTicketIds');
        for ($page = 0; $page < 5 && $cursor; $page++) {
            $next = $this->actingAs($user, 'sanctum')
                ->getJson('/api/offline-sync/tickets?per_page=2&cursor='.$cursor, $headers)->assertOk();
            $this->assertLessThanOrEqual(2, count($next->json('data.deletedTicketIds')));
            $seen = array_merge($seen, $next->json('data.deletedTicketIds'));
            $cursor = $next->json('data.hasMore') ? $next->json('data.nextCursor') : null;
        }
        $this->assertCount(5, array_unique($seen));
    }

    private function tier1Organizer(array $attrs = []): array
    {
        foreach (['admin', 'organizer'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name]);
        }
        config(['organizer.kyc.provider' => 'sandbox']);
        $user = User::factory()->create(['name' => 'Adewale Bello', 'role' => 'organizer']);
        $organizer = Organizer::create(array_merge([
            'user_id' => $user->id, 'userId' => $user->id,
            'displayName' => 'Adewale Bello', 'email' => $user->email,
            'verificationStatus' => 'verified', 'currency' => 'NGN', 'isPublic' => true,
            'phone_verified_at' => now(), 'bank_verified_at' => now(),
            'bank_account_name' => 'Adewale Bello', 'verification_tier' => 1,
        ], $attrs));

        return [$user, $organizer];
    }

    // #50 failed re-verification preserves verified KYC.
    public function test_failed_reverification_preserves_verified_kyc(): void
    {
        [$user, $organizer] = $this->tier1Organizer();
        $payload = ['type' => 'bvn', 'number' => '12345678901',
            'legalName' => 'Adewale Bello', 'dateOfBirth' => '1990-05-01', 'consent' => true];
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $payload)->assertOk();
        $this->assertSame('verified', $organizer->fresh()->kyc_status);

        // A different, failing number must not downgrade tier/status.
        $this->actingAs($user, 'sanctum')->postJson('/api/organizers/me/verification/identity',
            array_merge($payload, ['number' => '11111111111']));
        $fresh = $organizer->fresh();
        $this->assertSame('verified', $fresh->kyc_status);
        $this->assertSame(2, (int) $fresh->verification_tier);
    }

    // #51 stale manual-review decision refused after newer check.
    public function test_stale_manual_review_decision_refused(): void
    {
        [$user, $organizer] = $this->tier1Organizer();
        $payload = ['type' => 'bvn', 'number' => '12345679999',
            'legalName' => 'Adewale Bello', 'dateOfBirth' => '1990-05-01', 'consent' => true];
        $this->actingAs($user, 'sanctum')
            ->postJson('/api/organizers/me/verification/identity', $payload)->assertStatus(202);
        $stale = OrganizerVerificationCheck::where('status', 'manual_review')->firstOrFail();

        // Newer passing verification supersedes the manual check.
        $this->actingAs($user, 'sanctum')->postJson('/api/organizers/me/verification/identity',
            array_merge($payload, ['number' => '12345678901']))->assertOk();
        $this->assertSame('verified', $organizer->fresh()->kyc_status);
        $verifiedHash = $organizer->fresh()->identity_hash;

        $admin = User::factory()->create(['role' => 'admin']);
        $admin->roles()->attach(Role::where('name', 'admin')->value('id'));
        $this->actingAs($admin, 'sanctum')
            ->postJson("/api/admin/organizers/{$organizer->id}/verification-checks/{$stale->id}/review",
                ['decision' => 'reject', 'reason' => 'stale'])
            ->assertStatus(422);
        $this->assertSame('verified', $organizer->fresh()->kyc_status);
        $this->assertSame($verifiedHash, $organizer->fresh()->identity_hash);
    }

    // #52 notificationPreferences allow-list + #53 email restriction.
    public function test_profile_settings_prefs_bounded_and_email_restricted(): void
    {
        [$user, $organizer] = $this->organizerUser(['notificationPreferences' => ['junk' => str_repeat('x', 100)]]);
        Sanctum::actingAs($user);

        $this->putJson('/api/organizers/me/profile-settings', [
            'notificationPreferences' => ['evil' => ['nested' => true]],
        ])->assertStatus(422);
        $this->putJson('/api/organizers/me/profile-settings', [
            'notificationPreferences' => ['ticketSales' => 'banana'],
        ])->assertStatus(422);
        $this->putJson('/api/organizers/me/profile-settings', [
            'notificationPreferences' => ['ticketSales' => false],
        ])->assertOk();
        $prefs = $organizer->fresh()->notificationPreferences;
        $this->assertSame(['ticketSales' => false], $prefs);

        // Third-party organizer email rejected; account email ok.
        $this->patchJson('/api/organizers/me/update', ['email' => 'victim@example.com'])
            ->assertStatus(422);
        $this->patchJson('/api/organizers/me/update', ['email' => $user->email])->assertOk();
    }

    // #53 contact mail goes to account email, not planted profile email.
    public function test_contact_mail_uses_account_email(): void
    {
        Mail::fake();
        [$user, $organizer] = $this->organizerUser([
            'isPublic' => true, 'email' => 'victim@example.com',
        ]);
        $sender = User::factory()->create();
        Sanctum::actingAs($sender);
        $this->postJson("/api/organizers/{$organizer->id}/contact", [
            'subject' => 'Hello there', 'message' => 'A sufficiently long message.',
        ])->assertOk();
        Mail::assertQueued(\App\Mail\OrganizerContactMessage::class,
            fn ($mail) => $mail->hasTo($user->email) && ! $mail->hasTo('victim@example.com'));
    }

    // #54/#55 payment method cap + bounded index.
    public function test_payment_method_cap_and_bounded_index(): void
    {
        $user = User::factory()->create();
        PaymentMethod::factory()->count(PaymentMethod::MAX_PER_USER)->for($user)->create();
        Sanctum::actingAs($user);

        $this->getJson('/api/user/payment-methods')->assertOk()
            ->assertJsonCount(PaymentMethod::MAX_PER_USER, 'data');
        $this->postJson('/api/user/payment-methods', [
            'gateway' => 'paystack', 'type' => 'card',
            'gateway_payment_method_id' => 'sig_over_cap', 'last_four' => '4242',
        ])->assertStatus(422);
        $this->assertSame(PaymentMethod::MAX_PER_USER,
            PaymentMethod::where('user_id', $user->id)->count());
    }

    // #56/#57 gateway timeouts configured and error bodies sanitized.
    public function test_gateway_transfer_errors_are_sanitized(): void
    {
        Http::fake([
            'api.paystack.co/transferrecipient' => Http::response([
                'status' => false,
                'message' => 'Account 0123456789 is invalid',
                'data' => ['account_number' => '0123456789', 'account_name' => 'Secret Name'],
            ], 400),
            'api.flutterwave.com/*' => Http::response([
                'status' => 'error', 'message' => 'Transfer to 0123456789 failed',
                'data' => ['account_number' => '0123456789'],
            ], 400),
        ]);
        $bank = ['account_name' => 'Ada', 'account_number' => '0123456789', 'bank_code' => '058'];

        try {
            (new PaystackService('pk', 'sk'))->transfer(100, $bank, 'payout', 'ref-1');
            $this->fail('expected exception');
        } catch (\Exception $e) {
            $this->assertStringNotContainsString('0123456789', $e->getMessage());
            $this->assertStringNotContainsString('Secret Name', $e->getMessage());
            $this->assertStringContainsString('***6789', $e->getMessage());
        }
        try {
            (new FlutterwaveService('pk', 'sk', '', 'https://api.flutterwave.com/v3', 'hash'))
                ->transfer(100, $bank, 'payout', 'ref-2');
            $this->fail('expected exception');
        } catch (\Exception $e) {
            $this->assertStringNotContainsString('0123456789', $e->getMessage());
        }
        // Source-level: every gateway call in both services times out.
        foreach (['PaystackService', 'FlutterwaveService'] as $name) {
            $src = file_get_contents(__DIR__.'/../../app/Features/Payment/Services/'.$name.'.php');
            $this->assertStringNotContainsString('->body()', $src);
            preg_match_all('/Http::withToken.*?->(?:post|get)\(/s', $src, $m);
            foreach ($m[0] as $call) {
                $this->assertStringContainsString('->timeout(', $call, $name);
            }
        }
    }

    // #58 payout summary average computed without hydrating rows.
    public function test_payout_summary_avg_processing_hours(): void
    {
        [, $organizer] = $this->organizerUser();
        Payout::factory()->completed()->create([
            'organizer_id' => $organizer->id, 'currency' => 'NGN',
            'created_at' => now()->subHours(10),
            'processing_started_at' => now()->subHours(8),
            'completed_at' => now()->subHours(2),
        ]);
        Payout::factory()->completed()->create([
            'organizer_id' => $organizer->id, 'currency' => 'NGN',
            'created_at' => now()->subHours(6),
            'processing_started_at' => null,
            'completed_at' => now()->subHours(2),
        ]);
        $summary = app(PayoutSummaryService::class)->summarize(
            Payout::query()->where('organizer_id', $organizer->id), $organizer->id, 'NGN');
        // (6h + 4h) / 2 = 5h.
        $this->assertEqualsWithDelta(5.0, $summary['avg_processing_hours'], 0.05);
    }

    // #59 anti-join exclusion + organizer-scoped settled ids.
    public function test_settlement_exclude_settled_anti_join(): void
    {
        [, $organizer] = $this->organizerUser();
        [, $other] = $this->organizerUser();
        $event = Event::factory()->create(['organizer_id' => $organizer->id]);
        $settled = Order::factory()->create(['event_id' => $event->id, 'status' => 'completed']);
        $unsettled = Order::factory()->create(['event_id' => $event->id, 'status' => 'completed']);
        SettlementConsumption::create([
            'payout_id' => (string) \Illuminate\Support\Str::uuid(),
            'organizer_id' => $organizer->id, 'kind' => 'order',
            'order_id' => (string) $settled->id, 'amount' => 100, 'currency' => 'NGN',
        ]);

        $svc = app(SettlementService::class);
        $query = DB::table('orders')->where('orders.event_id', $event->id);
        $svc->excludeSettled($query, 'orders.id', 'order', 'order_id');
        $ids = $query->pluck('orders.id')->map(fn ($id) => (string) $id)->all();
        $this->assertSame([(string) $unsettled->id], $ids);

        $this->assertSame([(string) $settled->id],
            $svc->settledIds('order_id', 'order', (int) $organizer->id));
        $this->assertSame([], $svc->settledIds('order_id', 'order', (int) $other->id));
    }

    // #60 pricing window creation cap + bounded public pricing.
    public function test_pricing_window_cap_and_public_bounds(): void
    {
        [$user, $organizer] = $this->organizerUser();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published', 'is_public' => true,
            'end_datetime' => now()->addDays(30),
        ]);
        $tier = TicketTier::factory()->create([
            'event_id' => $event->id, 'status' => 'published', 'is_active' => true,
        ]);
        for ($i = 0; $i < 50; $i++) {
            PricingWindow::create([
                'event_id' => $event->id, 'ticket_category_id' => $tier->id,
                'window_name' => "W{$i}", 'price' => 1000, 'is_active' => false,
                'start_date_time' => now()->addDays($i + 1),
                'end_date_time' => now()->addDays($i + 1)->addHours(1),
            ]);
        }
        Sanctum::actingAs($user);
        $this->postJson("/api/organizer/events/{$event->id}/pricing-windows", [
            'window_name' => 'One too many', 'ticket_category_id' => $tier->id,
            'start_date_time' => now()->addDays(60)->toDateTimeString(),
            'end_date_time' => now()->addDays(61)->toDateTimeString(),
            'price' => 1000, 'is_active' => false,
        ])->assertStatus(422);

        $this->getJson("/api/events/{$event->id}/pricing")->assertOk()
            ->assertJsonPath('total_windows', 0);
        $this->getJson("/api/public/events/{$event->id}/pricing-windows")->assertOk()
            ->assertJsonCount(0, 'data');
    }
}

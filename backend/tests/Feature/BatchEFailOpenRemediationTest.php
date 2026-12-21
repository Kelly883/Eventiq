<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Payment;
use App\Features\Checkout\Models\Ticket;
use App\Features\Payouts\Models\Payout;
use App\Features\Refunds\Models\RefundRequest;
use App\Models\Event;
use App\Models\Organizer;
use App\Models\Role;
use App\Models\TicketTier;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\RateLimiter;
use Tests\TestCase;

/**
 * Batch E (steps 227,229,230,233,236,237,238,239,241) backend:
 * check-in delta stats (233), refund sort + cursor (236), payout
 * sort/revenue (237), payment sort + pending refund id (238).
 */
class BatchEFailOpenRemediationTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();
        foreach (['admin', 'organizer', 'attendee'] as $name) {
            Role::firstOrCreate(['name' => $name], ['description' => $name, 'isSystemRole' => true]);
        }
        RateLimiter::for('venue-check-in-stats', fn () => \Illuminate\Cache\RateLimiting\Limit::perMinute(9999));
        $this->admin = $this->makeUser('admin');
    }

    private function makeUser(string $role): User
    {
        $user = User::factory()->create([
            'role' => $role,
            'role_id' => Role::where('name', $role)->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ]);
        $user->roles()->sync([Role::where('name', $role)->value('id')]);

        return $user;
    }

    private function asAdmin()
    {
        return $this->actingAs($this->admin, 'sanctum');
    }

    public function test_check_in_stats_delta_since_last_update(): void
    {
        $organizer = Organizer::factory()->create();
        $event = Event::factory()->create([
            'organizer_id' => $organizer->id, 'status' => 'published', 'capacity' => 100,
            'start_datetime' => now()->addDays(2), 'end_datetime' => now()->addDays(2)->addHours(2),
        ]);
        $tier = TicketTier::factory()->create(['event_id' => $event->id]);
        $ticket = Ticket::factory()->create([
            'event_id' => $event->id, 'ticket_tier_id' => $tier->id, 'status' => 'valid',
        ]);
        $ticket->forceFill(['updated_at' => now()->subMinutes(5)])->saveQuietly();

        $full = $this->asAdmin()->getJson("/api/venue/check-ins/stats?event_id={$event->id}")
            ->assertOk();
        $full->assertJsonPath('data.changed', true);
        $lastUpdateAt = $full->json('data.lastUpdateAt');
        $this->assertNotEmpty($lastUpdateAt);
        $this->assertSame(1, $full->json('data.total'));

        // Unchanged watermark: delta answer, no counts.
        $delta = $this->asAdmin()->getJson(
            "/api/venue/check-ins/stats?event_id={$event->id}&since=".urlencode($lastUpdateAt)
        )->assertOk();
        $delta->assertJsonPath('data.changed', false);
        $this->assertNull($delta->json('data.total'));

        // Older watermark: changed counts + checkedInSince.
        $ticket->forceFill([
            'status' => 'checked_in', 'checked_in' => true,
            'checked_in_at' => now(), 'updated_at' => now(),
        ])->saveQuietly();
        $changed = $this->asAdmin()->getJson(
            "/api/venue/check-ins/stats?event_id={$event->id}&since=".urlencode($lastUpdateAt)
        )->assertOk();
        $changed->assertJsonPath('data.changed', true);
        $this->assertSame(1, $changed->json('data.checked_in'));
        $this->assertSame(1, $changed->json('data.checkedInSince'));

        $this->asAdmin()->getJson("/api/venue/check-ins/stats?event_id={$event->id}&since=not-a-date")
            ->assertStatus(422)->assertJsonValidationErrors('since');

        // Non-venue-staff cannot read stats.
        $attendee = $this->makeUser('attendee');
        $this->actingAs($attendee, 'sanctum')
            ->getJson("/api/venue/check-ins/stats?event_id={$event->id}")
            ->assertStatus(403);
    }

    public function test_admin_refunds_server_sort_and_cursor_pagination(): void
    {
        foreach ([300, 100, 200] as $amount) {
            RefundRequest::factory()->create([
                'refund_amount' => $amount, 'original_amount' => $amount,
                'status' => 'pending',
            ]);
        }

        $sorted = $this->asAdmin()->getJson(
            '/api/admin/refunds?sort_by=refund_amount&sort_order=asc&per_page=10'
        )->assertOk();
        $this->assertSame(
            ['100.00', '200.00', '300.00'],
            collect($sorted->json('data'))->map(
                fn ($r) => number_format((float) ($r['refundAmount'] ?? $r['refund_amount']), 2, '.', '')
            )->all()
        );

        $this->asAdmin()->getJson('/api/admin/refunds?sort_by=evil')
            ->assertStatus(422)->assertJsonValidationErrors('sort_by');
        $this->asAdmin()->getJson('/api/admin/refunds?pagination=cursor&cursor=not-a-cursor')
            ->assertStatus(422)->assertJsonValidationErrors('cursor');

        $page1 = $this->asAdmin()->getJson(
            '/api/admin/refunds?pagination=cursor&sort_by=refund_amount&sort_order=asc&per_page=2'
        )->assertOk();
        $this->assertCount(2, $page1->json('data'));
        $this->assertTrue($page1->json('meta.has_more'));
        $cursor = $page1->json('meta.next_cursor');
        $this->assertNotEmpty($cursor);

        $page2 = $this->asAdmin()->getJson(
            '/api/admin/refunds?pagination=cursor&sort_by=refund_amount&sort_order=asc&per_page=2&cursor='.urlencode($cursor)
        )->assertOk();
        $this->assertCount(1, $page2->json('data'));
        $this->assertFalse($page2->json('meta.has_more'));
        $ids = collect($page1->json('data'))->concat($page2->json('data'))
            ->map(fn ($r) => $r['refundRequestId'] ?? $r['id'])->all();
        $this->assertCount(3, array_unique($ids));

        // Offset compat remains.
        $this->asAdmin()->getJson('/api/admin/refunds?page=1&per_page=2')
            ->assertOk()->assertJsonPath('meta.current_page', 1);
    }

    public function test_payout_sort_and_revenue_range_admin_and_organizer(): void
    {
        $organizer = Organizer::factory()->create();
        Payout::factory()->create([
            'organizer_id' => $organizer->id, 'gross_revenue' => '5000.00',
            'payout_amount' => '4000.00',
        ]);
        Payout::factory()->create([
            'organizer_id' => $organizer->id, 'gross_revenue' => '9000.00',
            'payout_amount' => '8000.00',
        ]);

        $admin = $this->asAdmin()->getJson(
            '/api/admin/settlements?sort_by=gross_revenue&sort_order=asc&min_revenue=6000'
        )->assertOk();
        $this->assertCount(1, $admin->json('data'));
        $this->asAdmin()->getJson('/api/admin/settlements?sort_by=evil')
            ->assertStatus(422)->assertJsonValidationErrors('sort_by');

        $sorted = $this->asAdmin()->getJson(
            '/api/admin/settlements?sort_by=gross_revenue&sort_order=desc'
        )->assertOk();
        $gross = collect($sorted->json('data'))->map(
            fn ($r) => (float) ($r['grossRevenue'] ?? $r['gross_revenue'])
        )->all();
        $this->assertSame([9000.0, 5000.0], $gross);

        // Organizer endpoint: camelCase sort + revenue range.
        $orgUser = $this->makeUser('organizer');
        $organizer->forceFill(['user_id' => $orgUser->id])->save();
        $mine = $this->actingAs($orgUser, 'sanctum')->getJson(
            '/api/organizer/payouts/list?sort_by=grossRevenue&sort_dir=asc&min_revenue=6000'
        )->assertOk();
        $this->assertCount(1, $mine->json('data'));
        $this->actingAs($orgUser, 'sanctum')->getJson(
            '/api/organizer/payouts/list?sort_by=evil'
        )->assertStatus(400);
    }

    public function test_admin_payments_sort_and_pending_refund_id(): void
    {
        $cheap = Payment::factory()->create(['amount' => 100, 'status' => 'success']);
        $pricey = Payment::factory()->create(['amount' => 900, 'status' => 'success']);
        $refund = RefundRequest::factory()->create([
            'status' => 'pending', 'payment_id' => $pricey->id,
        ]);

        $sorted = $this->asAdmin()->getJson(
            '/api/admin/payments/reconciliation?sort_by=amount&sort_order=asc'
        )->assertOk();
        $amounts = collect($sorted->json('data'))->map(fn ($r) => (float) $r['amount'])->all();
        $this->assertSame([100.0, 900.0], $amounts);
        $byId = collect($sorted->json('data'))->keyBy('id');
        $this->assertSame($refund->id, $byId[(string) $pricey->id]['pendingRefundRequestId']);
        $this->assertNull($byId[(string) $cheap->id]['pendingRefundRequestId']);

        $this->asAdmin()->getJson('/api/admin/payments/reconciliation?sort_by=evil')
            ->assertStatus(422)->assertJsonValidationErrors('sort_by');
    }
}

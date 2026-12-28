<?php

namespace Tests\Feature;

use App\Models\Event;
use App\Models\Organizer;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * Production 2026-12-28: POST /api/organizer/events 500ed with
 * SQLSTATE 25P02 on requiresFirstPublishReview's exists() inside
 * EventController::store's transaction — the same poisoned-
 * connection class as become-organizer (2026-12-27/28). The
 * ClearAbortedConnectionState middleware (mutating API routes,
 * innermost) must clear the inherited aborted state before the
 * controller, whatever endpoint it is.
 */
class AbortedConnectionGuardTest extends TestCase
{
    use RefreshDatabase;

    private function makeOrganizer(): array
    {
        $user = User::factory()->create(['role' => 'organizer']);
        $organizer = Organizer::factory()->create(['user_id' => $user->id]);
        $token = $user->createToken('test-token')->plainTextToken;

        return [$user, $organizer, $token];
    }

    private function payload(string $title): array
    {
        return [
            'title' => $title,
            'description' => 'Poison regression',
            'start_datetime' => now()->addDays(10)->toDateTimeString(),
            'end_datetime' => now()->addDays(10)->addHours(4)->toDateTimeString(),
            'venue_name' => 'Main Arena',
            'venue_address' => '123 Street',
            'capacity' => 500,
            // Published exercises requiresFirstPublishReview,
            // the exact exists() that 25P02ed in production.
            'status' => 'published',
            'ticket_tiers' => [
                ['name' => 'Regular', 'price' => 1000, 'quantity' => 200],
            ],
        ];
    }

    private function cleanup(User $user, Organizer $organizer): void
    {
        try {
            DB::connection()->getPdo()->exec('ROLLBACK');
        } catch (\Throwable) {
        }
        while (DB::transactionLevel() > 0) {
            DB::rollBack();
        }
        // Event creation writes audit_logs rows that survive the
        // RefreshDatabase rollback (this test commits for real);
        // left behind they poison every later audit-count test in
        // the suite (CI #813 Postgres: +2 rows). Delete before
        // the user row (FK would null user_id) and before events.
        try {
            DB::table('audit_logs')
                ->where('user_id', $user->id)
                ->orWhere('adminId', $user->id)
                ->orWhere('targetUserId', $user->id)
                ->delete();
        } catch (\Throwable) {
        }
        try {
            DB::table('sessions')->where('user_id', $user->id)->delete();
        } catch (\Throwable) {
        }
        Event::where('organizer_id', $organizer->id)->forceDelete();
        Organizer::withTrashed()->where('id', $organizer->id)->forceDelete();
        DB::table('role_user')->where('user_id', $user->id)->delete();
        DB::table('personal_access_tokens')->where('tokenable_id', $user->id)->delete();
        DB::table('users')->where('id', $user->id)->delete();
        DB::beginTransaction(); // restore RefreshDatabase level
    }

    public function test_create_event_recovers_from_poisoned_outer_transaction(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres aborted-transaction behaviour.');
        }
        [$user, $organizer, $token] = $this->makeOrganizer();
        DB::commit(); // leave RefreshDatabase txn; rows are real
        try {
            DB::beginTransaction();
            try {
                DB::statement('SELECT * FROM table_that_does_not_exist_xyz');
            } catch (\Throwable) {
                // Swallowed best-effort error — the poison.
            }
            $this->assertSame(1, DB::transactionLevel());

            $this->withHeader('Authorization', 'Bearer '.$token)
                ->postJson('/api/organizer/events', $this->payload('Poisoned Outer Event'))
                ->assertCreated()
                ->assertJsonPath('data.title', 'Poisoned Outer Event');
            $this->assertDatabaseHas('events', [
                'title' => 'Poisoned Outer Event',
                'organizer_id' => $organizer->id,
            ]);
        } finally {
            $this->cleanup($user, $organizer);
        }
    }

    public function test_create_event_recovers_from_pooled_aborted_connection(): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            $this->markTestSkipped('Postgres aborted-transaction behaviour.');
        }
        [$user, $organizer, $token] = $this->makeOrganizer();
        DB::commit();
        try {
            $pdo = DB::connection()->getPdo();
            $pdo->exec('BEGIN');
            try {
                $pdo->exec('SELECT * FROM table_that_does_not_exist_xyz');
            } catch (\Throwable) {
            }
            $this->assertSame(0, DB::transactionLevel());

            $this->withHeader('Authorization', 'Bearer '.$token)
                ->postJson('/api/organizer/events', $this->payload('Pooled Poison Event'))
                ->assertCreated()
                ->assertJsonPath('data.title', 'Pooled Poison Event');
            $this->assertDatabaseHas('events', [
                'title' => 'Pooled Poison Event',
                'organizer_id' => $organizer->id,
            ]);
        } finally {
            $this->cleanup($user, $organizer);
        }
    }
}

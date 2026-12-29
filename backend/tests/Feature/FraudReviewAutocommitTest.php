<?php

namespace Tests\Feature;

use App\Features\Fraud\Models\FraudEvent;
use App\Models\AuditLog;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Prod 2026-12-29: PATCH /api/admin/fraud/alerts/{id}/review 500ed
 * SQLSTATE 25P02 — DB::transaction + lockForUpdate select succeeded,
 * then the fraud_events UPDATE died "current transaction is aborted"
 * on the Neon pooler. Review is now autocommit: pre-read, one
 * conditional UPDATE keyed on the exact stored status (CAS claim),
 * audit insert as its own statement, compensating revert if the
 * audit insert fails.
 */
class FraudReviewAutocommitTest extends TestCase
{
    use RefreshDatabase;

    private function makeAdmin(): User
    {
        $admin = User::factory()->create(['emailVerified' => true]);
        $role = Role::firstOrCreate(
            ['name' => 'admin'],
            ['description' => 'Administrator', 'isSystemRole' => true]
        );
        $admin->roles()->attach($role);

        return $admin;
    }

    private function makeAlert(array $attrs = []): FraudEvent
    {
        return FraudEvent::factory()->create(array_merge([
            'user_id' => User::factory()->create()->id,
            'status' => 'pending',
            'risk_score' => 55,
            'risk_level' => 'medium',
            'amount' => 15000,
            'currency' => 'NGN',
            'payment_gateway' => 'paystack',
            'payment_intent_id' => 'ref_' . Str::uuid(),
        ], $attrs));
    }

    public function test_review_source_has_no_explicit_transaction_or_row_lock(): void
    {
        $source = file_get_contents(
            app_path('Features/Fraud/Http/Controllers/AdminFraudController.php')
        );

        // The pooler-poison shape must not come back. (The docblock
        // names the old shape in prose; pin the call forms.)
        $this->assertStringNotContainsString('DB::transaction(', $source);
        $this->assertStringNotContainsString('->lockForUpdate()', $source);
        // The claim is a conditional update on the stored status.
        $this->assertStringContainsString("->where('status', \$snapshot['status'])", $source);
    }

    public function test_approve_lands_with_audit_row(): void
    {
        $admin = $this->makeAdmin();
        $alert = $this->makeAlert(['status' => 'auto_blocked', 'risk_score' => 85]);

        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review", [
                'action' => 'approve', 'note' => 'Verified with customer',
            ])
            ->assertOk()
            ->assertJsonPath('data.status', 'approved')
            ->assertJsonPath('data.reviewed_by.id', $admin->id)
            ->assertJsonPath('data.review_note', 'Verified with customer');

        $alert->refresh();
        $this->assertSame('approved', $alert->status);
        $this->assertSame('approved', $alert->resolution);
        $this->assertSame($admin->id, $alert->reviewed_by);
        $this->assertNotNull($alert->reviewed_at);

        $this->assertSame(1, AuditLog::where('action', 'fraud_review_approve')
            ->where('target_id', $alert->id)->count());
    }

    public function test_legacy_stored_status_is_claimable_and_terminal_stays_422(): void
    {
        $admin = $this->makeAdmin();

        // Legacy 'flagged' canonicalizes to pending; the CAS keys on
        // the exact stored value, so it must still transition.
        $legacy = $this->makeAlert(['status' => 'flagged']);
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$legacy->id}/review", ['action' => 'dismiss'])
            ->assertOk()->assertJsonPath('data.status', 'dismissed');
        $this->assertSame('dismissed', $legacy->refresh()->status);

        // A second review of the now-terminal alert is a 422 and
        // writes no second audit row (concurrent-reviewer loser
        // gets this same response via the 0-row claim).
        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$legacy->id}/review", ['action' => 'approve'])
            ->assertStatus(422);
        $this->assertSame('dismissed', $legacy->refresh()->status);
        $this->assertSame(1, AuditLog::where('target_id', $legacy->id)
            ->where('action', 'like', 'fraud_review_%')->count());
    }

    public function test_escalate_then_escalate_again_is_422_and_reject_works(): void
    {
        $admin = $this->makeAdmin();
        $alert = $this->makeAlert();

        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review", ['action' => 'escalate'])
            ->assertOk()->assertJsonPath('data.status', 'escalated');
        $this->assertNotNull($alert->refresh()->escalated_at);

        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review", ['action' => 'escalate'])
            ->assertStatus(422);

        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review", ['action' => 'reject'])
            ->assertOk()->assertJsonPath('data.status', 'rejected');
    }

    public function test_audit_failure_compensates_claim_back_to_snapshot(): void
    {
        $admin = $this->makeAdmin();
        $alert = $this->makeAlert(['status' => 'pending', 'review_notes' => 'original note']);

        AuditLog::creating(function () {
            throw new \RuntimeException('simulated audit persistence failure');
        });

        $this->actingAs($admin, 'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review", [
                'action' => 'approve', 'note' => 'should not stick',
            ])
            ->assertStatus(500);

        // No unaudited review: every claimed field is back to the
        // pre-review snapshot.
        $alert->refresh();
        $this->assertSame('pending', $alert->status);
        $this->assertNull($alert->reviewed_by);
        $this->assertNull($alert->reviewed_at);
        $this->assertSame('original note', $alert->review_notes);
        $this->assertNotSame('approved', $alert->resolution);
    }

    public function test_legacy_review_transaction_endpoint_uses_same_path(): void
    {
        $admin = $this->makeAdmin();
        $alert = $this->makeAlert();

        $this->actingAs($admin, 'sanctum')
            ->postJson('/api/admin/fraud/review-transaction', [
                'fraudEventId' => $alert->id,
                'decision' => 'approve',
                'notes' => 'legacy path',
            ])
            ->assertOk()->assertJsonPath('data.status', 'approved');

        $this->assertSame('approved', $alert->refresh()->status);
        $this->assertDatabaseHas('audit_logs', [
            'action' => 'fraud_review_approve',
            'target_id' => $alert->id,
        ]);
    }

    public function test_missing_alert_is_404_not_500(): void
    {
        $admin = $this->makeAdmin();

        $this->actingAs($admin, 'sanctum')
            ->patchJson('/api/admin/fraud/alerts/' . Str::uuid() . '/review', ['action' => 'approve'])
            ->assertNotFound();
    }
}

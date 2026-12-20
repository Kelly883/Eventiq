<?php
namespace Tests\Feature;
use App\Features\Fraud\Models\FraudEvent;
use App\Models\AuditLog;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;
/** PRD 275: fraud endpoint lockdown gaps. */
class SecurityStep275Test extends TestCase
{
    use RefreshDatabase;
    private User $admin; private User $attendee;
    protected function setUp(): void
    {
        parent::setUp();
        $role = Role::firstOrCreate(['name'=>'admin'],['description'=>'Administrator','isSystemRole'=>true]);
        $this->admin = User::factory()->create(['role'=>'admin','status'=>'active']);
        $this->admin->roles()->attach($role);
        $this->attendee = User::factory()->create(['role'=>'attendee','status'=>'active']);
    }
    private function alert(): FraudEvent
    {
        return FraudEvent::factory()->create(['user_id'=>$this->attendee->id,'status'=>'pending','risk_score'=>80,'risk_level'=>'high']);
    }
    public function test_review_transaction_alias_approves_and_audits(): void
    {
        $alert = $this->alert();
        $this->actingAs($this->admin,'sanctum')->postJson('/api/admin/fraud/review-transaction', [
            'fraudEventId'=>$alert->id,'decision'=>'approve','notes'=>'verified with bank',
        ])->assertOk();
        $this->assertSame('approved', $alert->fresh()->canonicalStatusValue());
        $this->assertTrue(AuditLog::where('action','fraud_review_approve')
            ->where('target_id',$alert->id)->where('user_id',$this->admin->id)
            ->whereNotNull('ip_address')->exists());
    }
    public function test_review_transaction_rejects_non_admin_and_unauthenticated(): void
    {
        $alert = $this->alert();
        $payload = ['fraudEventId'=>$alert->id,'decision'=>'reject'];
        $this->postJson('/api/admin/fraud/review-transaction',$payload)->assertUnauthorized();
        $this->actingAs($this->attendee,'sanctum')->postJson('/api/admin/fraud/review-transaction',$payload)->assertForbidden();
        $this->actingAs($this->attendee,'sanctum')->getJson('/api/admin/fraud/flagged-transactions')->assertForbidden();
        $this->actingAs($this->attendee,'sanctum')->getJson('/api/admin/fraud/transaction-details/'.$alert->id)->assertForbidden();
    }
    public function test_review_rate_limit_10_per_min(): void
    {
        // Invalid transitions still count against the review bucket;
        // the 11th review call in a minute is 429 (PRD 275), while
        // reads keep their separate 20/min bucket.
        $alert = $this->alert();
        for ($i=0;$i<10;$i++) {
            $this->actingAs($this->admin,'sanctum')
                ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review",['action'=>'approve'])
                ->assertStatus($i===0?200:422);
        }
        $this->actingAs($this->admin,'sanctum')
            ->patchJson("/api/admin/fraud/alerts/{$alert->id}/review",['action'=>'approve'])
            ->assertStatus(429);
    }
}

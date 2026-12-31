<?php

namespace Tests\Feature;

use App\Features\Checkout\Models\Payment;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * Slice D known defects: roles superadmin missing/counts, payments
 * Buyer/Method dash + Net 0 vs Gross, email-verified inconsistency,
 * Payment Volume trend with no value.
 */
class AdminAuditSliceDTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;

    protected function setUp(): void
    {
        parent::setUp();
        Role::firstOrCreate(['name' => 'admin'], ['description' => 'admin', 'isSystemRole' => true]);
        $this->admin = User::factory()->create([
            'role' => 'admin',
            'role_id' => Role::where('name', 'admin')->value('id'),
            'status' => 'active',
            'passwordHash' => Hash::make('password123'),
        ]);
        $this->admin->roles()->sync([Role::where('name', 'admin')->value('id')]);
    }

    public function test_roles_list_includes_superadmin_with_legacy_string_count(): void
    {
        // Legacy superadmin: role string only, no role row, no pivot.
        User::factory()->create(['role' => 'superadmin', 'status' => 'active']);

        $roles = collect($this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/roles')->assertOk()->json());

        $super = $roles->firstWhere('name', 'superadmin');
        $this->assertNotNull($super, 'superadmin role missing from list');
        $this->assertSame(1, $super['users_count']);
        $this->assertSame(1, $roles->firstWhere('name', 'admin')['users_count']);
    }

    public function test_reconciliation_net_derived_and_buyer_method_fallbacks(): void
    {
        $buyer = User::factory()->create(['email' => 'buyer@example.com']);
        Payment::factory()->create([
            'user_id' => $buyer->id,
            'status' => 'success',
            'amount' => 5000,
            'fees' => 75,
            'net_amount' => null,
            'currency' => 'NGN',
            'customer_email' => null,
            'payment_method' => null,
            'payment_channel' => 'bank_transfer',
        ]);

        $response = $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/payments/reconciliation')->assertOk();

        $this->assertSame('5000.00', $response->json('report.byStatus.success.gross'));
        $this->assertSame('4925.00', $response->json('report.byStatus.success.net'));
        $this->assertSame('buyer@example.com', $response->json('data.0.buyerEmail'));
        $this->assertSame('bank_transfer', $response->json('data.0.paymentMethod'));
        $this->assertSame('4925.00', $response->json('data.0.netAmount'));
    }

    public function test_email_verified_true_when_timestamp_set(): void
    {
        $user = User::factory()->create([
            'emailVerified' => false,
            'email_verified_at' => now(),
        ]);

        $response = $this->actingAs($this->admin, 'sanctum')
            ->getJson("/api/admin/users/{$user->id}")->assertOk();

        $this->assertTrue($response->json('data.emailVerified'));
    }

    public function test_dashboard_metrics_include_payment_volume(): void
    {
        Payment::factory()->count(3)->create(['status' => 'success']);

        $response = $this->actingAs($this->admin, 'sanctum')
            ->getJson('/api/admin/dashboard/metrics')->assertOk();

        $this->assertSame(3, $response->json('data.paymentVolume'));
    }
}

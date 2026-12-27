<?php

namespace Tests\Feature;

use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Production screenshot 2026-12-27: /admin/compliance/reports showed
 * "Something went wrong" + zero definitions. Definitions are static
 * config, so empty definitions mean the whole index request failed —
 * the generations table query is the unguarded failure point when
 * production schema diverges from fresh migrations (as it already
 * did for the organizer role/sequences). The corrective migration
 * must self-heal missing compliance report tables/columns.
 */
class ComplianceReportsMissingTablesTest extends TestCase
{
    use RefreshDatabase;

    public function test_corrective_migration_restores_missing_compliance_tables_and_endpoint_serves_definitions(): void
    {
        Cache::flush();
        RateLimiter::clear('compliance-list');

        $role = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        $admin = User::factory()->create();
        $admin->roles()->attach($role);

        // Simulate production schema divergence.
        Schema::dropIfExists('compliance_report_schedules');
        Schema::dropIfExists('compliance_report_generations');
        $this->assertFalse(Schema::hasTable('compliance_report_generations'));

        $migration = require database_path('migrations/2026_12_27_000004_ensure_compliance_report_tables.php');
        $migration->up();
        // Idempotent rerun (resumable partial apply).
        $migration->up();

        $this->assertTrue(Schema::hasTable('compliance_report_generations'));
        $this->assertTrue(Schema::hasTable('compliance_report_schedules'));
        $this->assertTrue(Schema::hasColumn('compliance_report_generations', 'includes_restricted'));

        $response = $this->actingAs($admin->fresh(), 'sanctum')
            ->getJson('/api/admin/compliance/reports');

        $response->assertOk();
        $this->assertCount(6, $response->json('definitions'));
        $this->assertSame([], $response->json('reports'));
        $this->assertSame([], $response->json('schedules'));

        $this->actingAs($admin->fresh(), 'sanctum')
            ->getJson('/api/admin/compliance/checklist')
            ->assertOk();
    }
}

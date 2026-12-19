<?php

namespace Tests\Feature;

use App\Features\Compliance\Models\AuditLog;
use App\Features\Compliance\Models\ComplianceReportGeneration;
use App\Models\Permission;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class ComplianceReportVisibilityTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Cache::flush();
        foreach (['compliance-list', 'compliance-export', 'compliance-report-generate'] as $key) {
            RateLimiter::clear($key);
        }
        Storage::fake('local');
    }

    private function makeAdmin(bool $super = false): User
    {
        $role = Role::firstOrCreate(['name' => 'admin'], ['description' => 'Administrator', 'isSystemRole' => true]);
        $user = User::factory()->create();
        $user->roles()->attach($role);
        if ($super) {
            $user->forceFill(['role' => 'superadmin'])->save();
        }

        return $user->fresh();
    }

    private function makeLog(string $classification, string $targetId): void
    {
        $log = new AuditLog();
        $log->forceFill([
            'user_id' => User::factory()->create()->id,
            'action' => 'user_login',
            'target_type' => 'user',
            'target_id' => $targetId,
            'status' => 'success',
            'compliance_classification' => $classification,
            'ip_address' => '127.0.0.1',
            'retention_date' => now()->addYears(7),
        ]);
        $log->save();
    }

    private function generateAs(User $user): int
    {
        $response = $this->actingAs($user, 'sanctum')
            ->postJson('/api/admin/compliance/reports/generate', [
                'reportCode' => 'access_audit',
                'filters' => [],
            ]);
        $response->assertOk()->assertJsonPath('status', 'ready');

        return (int) $response->json('id');
    }

    private function downloadCsv(User $user, int $id): string
    {
        $response = $this->actingAs($user, 'sanctum')
            ->get("/api/admin/compliance/reports/{$id}/download");
        $response->assertOk();

        return $response->streamedContent() ?: file_get_contents($response->getFile()->getPathname());
    }

    public function test_plain_admin_report_excludes_restricted_and_downloads_own(): void
    {
        $this->makeLog('internal', 'internal-target');
        $this->makeLog('restricted', 'restricted-target');
        $this->makeLog('confidential', 'confidential-target');
        $plain = $this->makeAdmin();

        $id = $this->generateAs($plain);
        $generation = ComplianceReportGeneration::findOrFail($id);
        $this->assertFalse((bool) $generation->includes_restricted);

        $csv = $this->downloadCsv($plain, $id);
        $this->assertStringContainsString('internal-target', $csv);
        $this->assertStringNotContainsString('restricted-target', $csv);
        $this->assertStringNotContainsString('confidential-target', $csv);
    }

    public function test_superadmin_report_includes_restricted_and_plain_admin_cannot_download_it(): void
    {
        $this->makeLog('internal', 'internal-target');
        $this->makeLog('restricted', 'restricted-target');
        $plain = $this->makeAdmin();
        $super = $this->makeAdmin(super: true);

        $id = $this->generateAs($super);
        $this->assertTrue((bool) ComplianceReportGeneration::findOrFail($id)->includes_restricted);

        $this->actingAs($plain, 'sanctum')
            ->get("/api/admin/compliance/reports/{$id}/download")
            ->assertForbidden();

        // List marks it non-downloadable for the plain admin.
        $list = $this->actingAs($plain, 'sanctum')->getJson('/api/admin/compliance/reports');
        $list->assertOk()->assertJsonPath('reports.0.downloadable', false)
            ->assertJsonPath('reports.0.includes_restricted', true);

        $csv = $this->downloadCsv($super, $id);
        $this->assertStringContainsString('restricted-target', $csv);
    }

    public function test_audit_view_restricted_admin_can_generate_and_download_restricted(): void
    {
        $this->makeLog('restricted', 'restricted-target');
        $super = $this->makeAdmin(super: true);
        $superId = $this->generateAs($super);

        $auditor = $this->makeAdmin();
        $permission = Permission::firstOrCreate(
            ['name' => 'audit.view_restricted'],
            ['description' => 'x', 'group' => 'audit', 'riskLevel' => 'high']
        );
        $auditor->permissions()->attach($permission->id);
        $auditor = $auditor->fresh();
        $this->assertTrue($auditor->canViewRestrictedAudit());

        $csv = $this->downloadCsv($auditor, $superId);
        $this->assertStringContainsString('restricted-target', $csv);

        $ownId = $this->generateAs($auditor);
        $this->assertTrue((bool) ComplianceReportGeneration::findOrFail($ownId)->includes_restricted);
    }

    public function test_legacy_unscoped_generation_fails_closed_for_plain_admin(): void
    {
        Storage::disk('local')->put('compliance-reports/legacy.csv', "id\n1\n");
        $generation = ComplianceReportGeneration::create([
            'report_code' => 'access_audit',
            'status' => 'ready',
            'result_location' => 'compliance-reports/legacy.csv',
            // includes_restricted omitted: DB default true (legacy unscoped).
        ]);
        $this->assertTrue((bool) $generation->fresh()->includes_restricted);

        $this->actingAs($this->makeAdmin(), 'sanctum')
            ->get("/api/admin/compliance/reports/{$generation->id}/download")
            ->assertForbidden();
        $this->actingAs($this->makeAdmin(super: true), 'sanctum')
            ->get("/api/admin/compliance/reports/{$generation->id}/download")
            ->assertOk();
    }

    public function test_checklist_is_derived_from_live_state(): void
    {
        $this->makeLog('internal', 'internal-target');
        ComplianceReportGeneration::create([
            'report_code' => 'access_audit',
            'status' => 'failed',
            'error_message' => 'boom',
        ]);

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->getJson('/api/admin/compliance/checklist');
        $response->assertOk();
        $items = collect($response->json('checklist'))->keyBy('id');
        $this->assertCount(7, $items);
        $this->assertTrue($items['audit_logging_active']['done']);
        $this->assertTrue($items['restricted_visibility_scoped']['done']);
        $this->assertTrue($items['report_definitions_configured']['done']);
        $this->assertFalse($items['no_failed_report_generations']['done']);
        $this->assertSame('attention', $items['no_failed_report_generations']['status']);
        $this->assertTrue($items['audit_retention_dates_set']['done']);
    }

    public function test_audit_export_is_streamed_and_row_capped(): void
    {
        config(['compliance.export_max_rows' => 2]);
        $this->makeLog('internal', 'target-1');
        $this->makeLog('internal', 'target-2');
        $this->makeLog('internal', 'target-3');

        $response = $this->actingAs($this->makeAdmin(), 'sanctum')
            ->get('/api/admin/compliance/audit-logs/export?format=csv');
        $response->assertOk();
        $response->assertHeader('X-Export-Max-Rows', '2');
        $lines = array_values(array_filter(explode("\n", trim($response->streamedContent()))));
        $this->assertCount(3, $lines); // header + capped 2 rows
    }
}

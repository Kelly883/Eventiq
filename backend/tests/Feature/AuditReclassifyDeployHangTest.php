<?php

namespace Tests\Feature;

use App\Support\AuditReclassificationBackfill;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * 2026-12-31: migration 2026_12_30_000106 hung boot-time migrate
 * (ALTER TABLE DISABLE TRIGGER, no lock_timeout, inside the
 * migration transaction) until Render's port-scan timeout killed
 * the deploy — backend froze on the predecessor build. The
 * backfill must raise classifications without ever hanging a
 * deploy: bounded lock waits, deferral instead of an indefinite
 * queue, and a rerunnable artisan command.
 */
class AuditReclassifyDeployHangTest extends TestCase
{
    use RefreshDatabase;

    private function seedAuditRow(string $action, string $classification): string
    {
        $id = (string) Str::uuid();
        DB::table('audit_logs')->insert([
            'id' => $id,
            'action' => $action,
            'target_type' => 'api_key',
            'target_id' => 'target-1',
            'status' => 'success',
            'source' => 'web',
            'compliance_classification' => $classification,
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        return $id;
    }

    public function test_backfill_raises_credential_rows_and_never_lowers(): void
    {
        $restricted = $this->seedAuditRow('api_key_created', 'internal');
        $confidential = $this->seedAuditRow('api_key_revoked', 'public');
        $pattern = $this->seedAuditRow('user_password_changed', 'internal');
        $untouched = $this->seedAuditRow('event_created', 'internal');
        $alreadyHigh = $this->seedAuditRow('api_key_created', 'restricted');

        $this->assertSame('done', AuditReclassificationBackfill::run());

        $rows = DB::table('audit_logs')->pluck('compliance_classification', 'id');
        $this->assertSame('restricted', $rows[$restricted]);
        $this->assertSame('confidential', $rows[$confidential]);
        $this->assertSame('confidential', $rows[$pattern]);
        $this->assertSame('internal', $rows[$untouched]);
        $this->assertSame('restricted', $rows[$alreadyHigh]);

        // Idempotent rerun (the artisan command path).
        $this->artisan('audit:reclassify-credential-actions')->assertExitCode(0);
    }

    public function test_migration_is_non_transactional_and_entrypoint_bounds_lock_waits(): void
    {
        $migration = (string) file_get_contents(
            database_path('migrations/2026_12_30_000106_reclassify_credential_audit_actions.php')
        );
        $this->assertStringContainsString('public $withinTransaction = false;', $migration);
        $this->assertStringNotContainsString('ALTER TABLE audit_logs DISABLE TRIGGER', $migration);

        $backfill = (string) file_get_contents(app_path('Support/AuditReclassificationBackfill.php'));
        $this->assertStringContainsString("SET lock_timeout = '3s'", $backfill);
        $this->assertStringContainsString("'deferred'", $backfill);

        // Boot migrate bounds lock waits via migrate:bounded, which
        // SETs timeouts after connecting. PGOPTIONS startup
        // parameters are rejected by Neon's pooler (2026-12-31), so
        // the entrypoint must never reintroduce them.
        $entry = (string) file_get_contents(base_path('docker-entrypoint.sh'));
        $this->assertStringContainsString('php artisan migrate:bounded', $entry);
        $this->assertStringNotContainsString('PGOPTIONS="-c', $entry);

        $bounded = (string) file_get_contents(app_path('Console/Commands/MigrateBounded.php'));
        $this->assertStringContainsString("SET lock_timeout = '15s'", $bounded);
        $this->assertStringContainsString("SET statement_timeout = '300s'", $bounded);
    }
}

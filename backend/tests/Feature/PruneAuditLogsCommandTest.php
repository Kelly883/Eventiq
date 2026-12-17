<?php

namespace Tests\Feature;

use App\Models\AuditLog;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class PruneAuditLogsCommandTest extends TestCase
{
    use RefreshDatabase;

    public function test_it_deletes_only_audit_logs_older_than_retention_window(): void
    {
        $oldLog = new AuditLog([
            'action' => 'old.event',
            'target_type' => 'test',
        ]);
        $oldLog->retention_date = now()->subDays(400);
        $oldLog->save();

        $recent = new AuditLog([
            'action' => 'recent.event',
            'target_type' => 'test',
        ]);
        $recent->retention_date = now()->addDays(10);
        $recent->save();

        $this->artisan('audit:prune', ['--days' => 365])->assertSuccessful();

        $this->assertDatabaseMissing('audit_logs', ['action' => 'old.event']);
        $this->assertDatabaseHas('audit_logs', ['id' => $recent->id, 'action' => 'recent.event']);
    }

    public function test_dry_run_reports_without_deleting(): void
    {
        $oldLog = new AuditLog([
            'action' => 'old.event',
            'target_type' => 'test',
        ]);
        $oldLog->retention_date = now()->subDays(400);
        $oldLog->save();

        $this->artisan('audit:prune', ['--days' => 365, '--dry-run' => true])->assertSuccessful();

        $this->assertDatabaseHas('audit_logs', ['id' => $oldLog->id, 'action' => 'old.event']);
    }

    public function test_prunes_in_chunks(): void
    {
        foreach (range(1, 5) as $i) {
            $log = new AuditLog([
                'action' => 'old.chunk.' . $i,
                'target_type' => 'test',
            ]);
            $log->retention_date = now()->subDays(400);
            $log->save();
        }

        $this->artisan('audit:prune', ['--days' => 365, '--chunk' => 2])->assertSuccessful();

        $this->assertDatabaseMissing('audit_logs', ['action' => 'old.chunk.1']);
        $this->assertDatabaseMissing('audit_logs', ['action' => 'old.chunk.5']);
        $this->assertEquals(0, AuditLog::withTrashed()->where('action', 'like', 'old.chunk.%')->count());
    }
}

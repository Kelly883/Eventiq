<?php

namespace Tests\Feature;

use App\Features\Delivery\Models\DeliveryEvent;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/**
 * Batch A FAIL-OPEN remediation: steps 56/57 (audit_logs checklist
 * columns/indexes present on both SQLite and Postgres) and step 95
 * (DeliveryEvent soft deletes coexisting with archived_at retention).
 */
class BatchAFailOpenRemediationTest extends TestCase
{
    use RefreshDatabase;

    public function test_audit_logs_has_step56_57_checklist_columns_and_indexes(): void
    {
        foreach (['adminId', 'targetUserId', 'oldValue', 'newValue', 'reason', 'action', 'created_at'] as $column) {
            $this->assertTrue(
                Schema::hasColumn('audit_logs', $column),
                "audit_logs.{$column} missing on " . DB::getDriverName()
            );
        }

        $indexes = collect(Schema::getIndexes('audit_logs'))
            ->map(fn ($i) => implode(',', $i['columns']))
            ->all();
        foreach (['adminId', 'targetUserId', 'created_at', 'targetUserId,created_at'] as $expected) {
            $this->assertContains($expected, $indexes, "audit_logs index ({$expected}) missing");
        }
    }

    public function test_delivery_event_soft_deletes_and_archives_independently(): void
    {
        $event = DeliveryEvent::factory()->create(['status' => 'sent']);

        $event->delete();
        $this->assertSoftDeleted($event);
        $this->assertNull(DeliveryEvent::find($event->id));
        $this->assertNotNull(DeliveryEvent::withTrashed()->find($event->id));

        $event->restore();
        $this->assertNotNull(DeliveryEvent::find($event->id));

        // archived_at retention is a separate axis from soft delete.
        $event->update(['archived_at' => now()]);
        $this->assertSame(0, DeliveryEvent::active()->whereKey($event->id)->count());
        $this->assertSame(1, DeliveryEvent::archived()->whereKey($event->id)->count());
        $this->assertNotNull(DeliveryEvent::find($event->id));
    }
}

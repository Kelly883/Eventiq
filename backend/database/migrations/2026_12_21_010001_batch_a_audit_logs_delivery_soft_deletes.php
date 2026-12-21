<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Batch A FAIL-OPEN remediation (steps 56/57/95):
 *
 * - audit_logs: the step-56/57 checklist columns (adminId,
 *   targetUserId, oldValue, newValue, reason) survive on Postgres
 *   but are absent from the migrated SQLite schema (driver
 *   divergence found in the 2026-12-20 verification audit). Add
 *   whichever are missing, plus the checklist indexes, so both
 *   engines converge. Columns are nullable and unwritten by current
 *   code (generic user_id/target/changed_fields remain canonical);
 *   this restores schema parity, it does not change write paths.
 *   No FK is added on the repair path: Postgres already has the
 *   step-57 FKs, and SQLite cannot add FKs to an existing table.
 *
 * - delivery_events (step 95): add deleted_at so DeliveryEvent can
 *   use SoftDeletes like DeliveryPreference. archived_at retention
 *   (ArchiveOldDeliveryEventsJob) is untouched; soft delete is an
 *   additional, explicit hide that default queries exclude.
 *
 * Guarded + resumable, autocommit per the Neon pooler convention
 * (withinTransaction=false, as in sibling corrective migrations).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (Schema::hasTable('audit_logs')) {
            $columns = [
                'adminId' => fn (Blueprint $t) => $t->uuid('adminId')->nullable(),
                'targetUserId' => fn (Blueprint $t) => $t->uuid('targetUserId')->nullable(),
                'oldValue' => fn (Blueprint $t) => $t->json('oldValue')->nullable(),
                'newValue' => fn (Blueprint $t) => $t->json('newValue')->nullable(),
                'reason' => fn (Blueprint $t) => $t->text('reason')->nullable(),
            ];
            foreach ($columns as $name => $definition) {
                if (! Schema::hasColumn('audit_logs', $name)) {
                    Schema::table('audit_logs', $definition);
                }
            }

            $indexes = [
                'audit_logs_adminid_index' => ['adminId'],
                'audit_logs_targetuserid_index' => ['targetUserId'],
                'audit_logs_created_at_index' => ['created_at'],
                'audit_logs_adminid_created_at_index' => ['adminId', 'created_at'],
                'audit_logs_targetuserid_created_at_index' => ['targetUserId', 'created_at'],
            ];
            foreach ($indexes as $name => $cols) {
                if (! $this->indexExists('audit_logs', $name)
                    && collect($cols)->every(fn ($c) => Schema::hasColumn('audit_logs', $c))) {
                    Schema::table('audit_logs', function (Blueprint $table) use ($cols, $name) {
                        $table->index($cols, $name);
                    });
                }
            }
        }

        if (Schema::hasTable('delivery_events')
            && ! Schema::hasColumn('delivery_events', 'deleted_at')) {
            Schema::table('delivery_events', function (Blueprint $table) {
                $table->softDeletes();
            });
        }
        if (Schema::hasTable('delivery_events')
            && Schema::hasColumn('delivery_events', 'deleted_at')
            && ! $this->indexExists('delivery_events', 'delivery_events_deleted_at_index')) {
            Schema::table('delivery_events', function (Blueprint $table) {
                $table->index('deleted_at', 'delivery_events_deleted_at_index');
            });
        }
    }

    public function down(): void
    {
        // Corrective migration: dropping the restored audit columns
        // would destroy pre-existing Postgres data, and dropping
        // deleted_at would un-hide soft-deleted delivery events.
        // No-op by design.
    }

    private function indexExists(string $table, string $index): bool
    {
        return match (DB::getDriverName()) {
            'sqlite' => DB::selectOne(
                "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name = ?",
                [$table, $index]
            ) !== null,
            'pgsql' => DB::selectOne(
                'SELECT indexname FROM pg_indexes WHERE tablename = ? AND indexname = ?',
                [$table, $index]
            ) !== null,
            'mysql' => DB::selectOne(
                'SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?',
                [$table, $index]
            ) !== null,
            default => false,
        };
    }
};

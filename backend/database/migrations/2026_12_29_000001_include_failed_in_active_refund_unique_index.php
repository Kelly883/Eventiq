<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * A FAILED refund request is still live money: ProcessRefundJob
 * auto-retries it from 'failed' and an admin can retry it manually.
 * The one-active-refund-per-ticket partial unique index must
 * therefore include 'failed' (matching
 * RefundStatusEnum::activeValues()), otherwise a replacement request
 * can be created while the failed one is still retryable and both
 * can pay out — a double refund.
 *
 * If duplicate active rows already exist for a ticket (a failed row
 * plus its replacement), index creation fails loudly: those rows
 * must be reconciled manually (one of them is a potential second
 * payout) before this migration can land. Nothing is auto-deleted.
 */
return new class extends Migration
{
    private const ACTIVE = "'pending', 'approved', 'processing', 'failed'";

    private const LEGACY_ACTIVE = "'pending', 'approved', 'processing'";

    public function up(): void
    {
        if (! Schema::hasTable('refund_requests')) {
            return;
        }
        $this->assertNoDuplicateActiveTickets();
        $this->recreateIndex(self::ACTIVE);
    }

    public function down(): void
    {
        if (! Schema::hasTable('refund_requests')) {
            return;
        }
        $this->recreateIndex(self::LEGACY_ACTIVE);
    }

    private function assertNoDuplicateActiveTickets(): void
    {
        $duplicates = DB::table('refund_requests')
            ->select('ticket_id')
            ->whereIn('status', ['pending', 'approved', 'processing', 'failed'])
            ->whereNull('deleted_at')
            ->whereNotNull('ticket_id')
            ->groupBy('ticket_id')
            ->havingRaw('COUNT(*) > 1')
            ->count();
        if ($duplicates > 0) {
            throw new RuntimeException(
                "Cannot include 'failed' in the active-refund unique index: {$duplicates} ticket(s) "
                .'already have multiple active (pending/approved/processing/failed) refund requests. '
                .'Reconcile them manually first — a failed refund plus its replacement can both pay out.'
            );
        }
    }

    private function recreateIndex(string $statuses): void
    {
        $driver = DB::getDriverName();
        if ($driver === 'mysql') {
            DB::statement('DROP INDEX idx_refund_requests_active_ticket_unique ON refund_requests');
            if (Schema::hasColumn('refund_requests', 'active_ticket_key')) {
                DB::statement('ALTER TABLE refund_requests DROP COLUMN active_ticket_key');
            }
            DB::statement(
                'ALTER TABLE refund_requests ADD COLUMN active_ticket_key VARCHAR(191) '
                ."GENERATED ALWAYS AS (CASE WHEN status IN ({$statuses}) "
                .'AND deleted_at IS NULL THEN CAST(ticket_id AS CHAR(191)) ELSE NULL END) STORED'
            );
            DB::statement('CREATE UNIQUE INDEX idx_refund_requests_active_ticket_unique ON refund_requests (active_ticket_key)');

            return;
        }
        // pgsql / sqlite partial unique index.
        DB::statement('DROP INDEX IF EXISTS idx_refund_requests_active_ticket_unique');
        DB::statement(
            'CREATE UNIQUE INDEX idx_refund_requests_active_ticket_unique '
            ."ON refund_requests (ticket_id) WHERE status IN ({$statuses}) AND deleted_at IS NULL"
        );
    }
};

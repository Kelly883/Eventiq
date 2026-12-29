<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\QueryException;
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
 *
 * Autocommit + guarded/resumable (2026-12-29): production runs
 * through the Neon PgBouncer pooler in transaction mode, which
 * aborts explicit multi-statement transactions with SQLSTATE
 * 25P02 ("current transaction is aborted") — the same poison that
 * broke publish/checkout. Laravel wraps Postgres migrations in a
 * transaction by default, so $withinTransaction = false is
 * load-bearing here: every statement below commits on its own.
 * Each step is idempotent, so a re-run after a partial attempt
 * (e.g. index dropped, CREATE never landed) converges instead of
 * failing, and an already-correct index is left untouched rather
 * than dropped and recreated (no unguarded window). Transient
 * pooler states are retried after clearing the aborted
 * connection state, mirroring the banner DB write retry.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    private const ACTIVE = ['pending', 'approved', 'processing', 'failed'];

    private const LEGACY_ACTIVE = ['pending', 'approved', 'processing'];

    private const INDEX = 'idx_refund_requests_active_ticket_unique';

    public function up(): void
    {
        $this->retryTransient(function (): void {
            if (! Schema::hasTable('refund_requests')) {
                return;
            }
            if ($this->indexAlreadyMatches(self::ACTIVE)) {
                return;
            }
            $this->assertNoDuplicateActiveTickets();
            $this->recreateIndex(self::ACTIVE);
        });
    }

    public function down(): void
    {
        $this->retryTransient(function (): void {
            if (! Schema::hasTable('refund_requests')) {
                return;
            }
            if ($this->indexAlreadyMatches(self::LEGACY_ACTIVE)) {
                return;
            }
            $this->recreateIndex(self::LEGACY_ACTIVE);
        });
    }

    /**
     * Retry the whole (idempotent) body on Neon-pooler
     * aborted/connection states, clearing inherited transaction
     * state between attempts. Real failures — duplicate active
     * rows, unique violations on CREATE — are not in the
     * transient set and surface immediately.
     */
    private function retryTransient(callable $body): void
    {
        $attempt = 0;
        while (true) {
            try {
                $body();

                return;
            } catch (QueryException $e) {
                $state = (string) ($e->errorInfo[0] ?? $e->getCode());
                if (++$attempt >= 3
                    || ! in_array($state, ['25P02', '40001', '40P01', '57P01', '08006', '08003', '55P03'], true)) {
                    throw $e;
                }
                // An aborted pooled connection can never commit;
                // roll it back and reconnect so the retry starts
                // from clean autocommit state.
                try {
                    DB::connection()->getPdo()->exec('ROLLBACK');
                } catch (Throwable) {
                }
                DB::reconnect();
            }
        }
    }

    private function assertNoDuplicateActiveTickets(): void
    {
        $duplicates = DB::table('refund_requests')
            ->select('ticket_id')
            ->whereIn('status', self::ACTIVE)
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

    /**
     * True when the live index definition already enforces
     * exactly the desired active-status set. Lets a re-run (or a
     * database where an earlier converge migration already built
     * the same index) no-op instead of dropping the guard.
     */
    private function indexAlreadyMatches(array $statuses): bool
    {
        $driver = DB::getDriverName();
        $definition = null;
        if ($driver === 'pgsql') {
            $definition = DB::selectOne(
                'SELECT indexdef FROM pg_indexes WHERE tablename = ? AND indexname = ?',
                ['refund_requests', self::INDEX]
            )?->indexdef;
        } elseif ($driver === 'sqlite') {
            $definition = DB::selectOne(
                "SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND name = ?",
                ['refund_requests', self::INDEX]
            )?->sql;
        } else {
            // MySQL uses a generated column; recreateIndex()
            // guards each of its steps individually.
            return false;
        }
        if (! is_string($definition) || $definition === '') {
            return false;
        }
        $definition = strtolower($definition);
        if (! str_contains($definition, 'unique')
            || ! str_contains($definition, 'deleted_at is null')) {
            return false;
        }
        foreach (['pending', 'approved', 'processing', 'failed'] as $status) {
            $inIndex = str_contains($definition, "'{$status}'");
            if ($inIndex !== in_array($status, $statuses, true)) {
                return false;
            }
        }

        return true;
    }

    private function recreateIndex(array $statuses): void
    {
        $statusList = "'".implode("', '", $statuses)."'";
        $driver = DB::getDriverName();
        if ($driver === 'mysql') {
            $indexExists = DB::selectOne(
                'SELECT COUNT(*) AS c FROM information_schema.statistics '
                .'WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?',
                ['refund_requests', self::INDEX]
            )?->c > 0;
            if ($indexExists) {
                DB::statement('DROP INDEX '.self::INDEX.' ON refund_requests');
            }
            if (Schema::hasColumn('refund_requests', 'active_ticket_key')) {
                DB::statement('ALTER TABLE refund_requests DROP COLUMN active_ticket_key');
            }
            DB::statement(
                'ALTER TABLE refund_requests ADD COLUMN active_ticket_key VARCHAR(191) '
                ."GENERATED ALWAYS AS (CASE WHEN status IN ({$statusList}) "
                .'AND deleted_at IS NULL THEN CAST(ticket_id AS CHAR(191)) ELSE NULL END) STORED'
            );
            DB::statement('CREATE UNIQUE INDEX '.self::INDEX.' ON refund_requests (active_ticket_key)');

            return;
        }
        // pgsql / sqlite partial unique index. DROP IF EXISTS +
        // CREATE keeps a re-run after a partial attempt convergent.
        DB::statement('DROP INDEX IF EXISTS '.self::INDEX);
        DB::statement(
            'CREATE UNIQUE INDEX '.self::INDEX
            ." ON refund_requests (ticket_id) WHERE status IN ({$statusList}) AND deleted_at IS NULL"
        );
    }
};

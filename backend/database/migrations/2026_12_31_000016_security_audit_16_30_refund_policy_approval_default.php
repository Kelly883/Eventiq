<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Security audit 2026-12-30 finding #23.
 *
 * 2026_07_22_074001 added refund_policies.requires_approval with
 * DEFAULT false and auto_approve_threshold NULL, so every policy
 * that predated the column silently became "auto-approve refunds
 * of any amount" (RefundService approves when !requiresApproval,
 * regardless of amount). A later converge migration defaulted new
 * columns to true but preserved the existing false values.
 *
 * Backfill the unsafe legacy shape — requires_approval = false
 * with no auto-approve threshold — to requiring approval. A
 * policy that deliberately opted into bounded auto-approval
 * (false with a threshold) is left untouched; an organizer who
 * truly wants unbounded auto-approval must re-opt-in explicitly
 * after this migration. Also flip the column default to true so
 * rows inserted outside Eloquent (which now defaults true in the
 * model) fail safe.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('refund_policies')
            || ! Schema::hasColumn('refund_policies', 'requires_approval')) {
            return;
        }

        $query = DB::table('refund_policies')->where('requires_approval', false);
        if (Schema::hasColumn('refund_policies', 'auto_approve_threshold')) {
            $query->whereNull('auto_approve_threshold');
        }
        $query->update(['requires_approval' => true]);

        $driver = DB::connection()->getDriverName();
        if ($driver === 'pgsql') {
            DB::statement('ALTER TABLE refund_policies ALTER COLUMN requires_approval SET DEFAULT true');
        } elseif ($driver === 'mysql') {
            DB::statement('ALTER TABLE refund_policies MODIFY requires_approval TINYINT(1) NOT NULL DEFAULT 1');
        }
        // SQLite cannot alter a column default in place; the model
        // attribute default covers application inserts there.
    }

    public function down(): void
    {
        // Irreversible by design: backfilled rows cannot be told
        // apart from policies that always required approval, and
        // restoring auto-approve-all would reintroduce the finding.
    }
};

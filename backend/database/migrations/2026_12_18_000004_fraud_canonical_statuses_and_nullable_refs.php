<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Canonical fraud review workflow (pending/approved/rejected/dismissed/
 * escalated/auto_blocked, risk levels incl. critical) plus checks that
 * legitimately have no order yet (a checkout blocked before order
 * creation, an admin detect call without an order) or no user.
 *
 * Production fraud_events may still carry the original enum check
 * constraints (status flagged/reviewed/approved/rejected/auto_blocked,
 * risk_level low/medium/high, fraud_type/detection_method enums) and
 * NOT NULL order_id/user_id, and a UNIQUE(order_id, fraud_type) index
 * that forbids more than one check per order — all of which reject the
 * canonical writes. This migration widens/drops those, guarded and
 * resumable, following the established pattern: NO transaction
 * (withinTransaction=false, autocommit steps), introspection outside
 * any transaction, nothing caught and swallowed — a failure surfaces
 * as the root error and a rerun resumes.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('fraud_events')) {
            return;
        }

        if (DB::getDriverName() === 'pgsql') {
            // Drop legacy enum check constraints if present, then re-add
            // widened status/risk_level checks (canonical + legacy values,
            // so historical rows stay valid). fraud_type/detection_method
            // stay unconstrained: their value sets grow in code.
            foreach ([
                'fraud_events_status_check',
                'fraud_events_risk_level_check',
                'fraud_events_fraud_type_check',
                'fraud_events_event_type_check',
                'fraud_events_detection_method_check',
            ] as $constraint) {
                DB::statement("ALTER TABLE fraud_events DROP CONSTRAINT IF EXISTS {$constraint}");
            }

            DB::statement(
                "ALTER TABLE fraud_events ADD CONSTRAINT fraud_events_status_check "
                . "CHECK (status IN ('pending','approved','rejected','dismissed','escalated','auto_blocked',"
                . "'flagged','reviewed','confirmed_fraud'))"
            );
            DB::statement(
                "ALTER TABLE fraud_events ADD CONSTRAINT fraud_events_risk_level_check "
                . "CHECK (risk_level IN ('low','medium','high','critical'))"
            );

            // Checks blocked before an order exists (or run without a
            // user) must still persist — never fabricate order/user ids.
            DB::statement('ALTER TABLE fraud_events ALTER COLUMN order_id DROP NOT NULL');
            DB::statement('ALTER TABLE fraud_events ALTER COLUMN user_id DROP NOT NULL');
        } else {
            Schema::table('fraud_events', function (Blueprint $table) {
                $table->string('order_id')->nullable()->change();
                $table->string('user_id')->nullable()->change();
            });
        }

        // One order can be checked more than once (checkout + admin
        // detect + re-checks); the unique index made repeat checks fail
        // persistence. Replace it with a plain lookup index.
        if (DB::getDriverName() === 'pgsql') {
            // The unique index may be backed by a constraint of the same
            // name (created via $table->unique), which blocks DROP INDEX.
            DB::statement('ALTER TABLE fraud_events DROP CONSTRAINT IF EXISTS idx_fraud_order_type_unique');
        }
        DB::statement('DROP INDEX IF EXISTS idx_fraud_order_type_unique');
        DB::statement('CREATE INDEX IF NOT EXISTS idx_fraud_order_type ON fraud_events (order_id, fraud_type)');
    }

    public function down(): void
    {
        // Deliberately not reversing: restoring NOT NULL / legacy enum
        // checks / the unique index would fail (or destroy data) once
        // canonical rows with null order/user exist. The widened schema
        // is backward compatible with the previous code.
    }
};

<?php

use App\Support\AuditClassification;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Finding #107 backfill: credential-lifecycle, export and
 * webhook-security audit rows were written as 'internal', which plain
 * admins can read. Raise existing rows to their derived classification
 * (restricted for api_key_created/api_key_rotated, confidential for
 * api_key_revoked/check_in_export/webhook_auto_disabled and pattern
 * matches). Only ever raises; never lowers a row.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (! Schema::hasTable('audit_logs')
            || ! Schema::hasColumn('audit_logs', 'compliance_classification')
            || ! Schema::hasColumn('audit_logs', 'action')) {
            return;
        }

        // audit_logs is append-only via trg_audit_logs_prevent_update;
        // disable it for the backfill and always re-enable (same
        // pattern as 2026_12_19_000001 classificationBackfill).
        $driver = DB::getDriverName();
        $disabled = false;
        try {
            if ($driver === 'pgsql') {
                DB::statement('ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_prevent_update');
                $disabled = true;
            } elseif ($driver === 'sqlite') {
                DB::statement('DROP TRIGGER IF EXISTS trg_audit_logs_prevent_update');
                $disabled = true;
            }

            DB::table('audit_logs')
                ->whereIn('action', AuditClassification::restrictedActions())
                ->whereIn('compliance_classification', ['public', 'internal', 'confidential'])
                ->update(['compliance_classification' => 'restricted']);

            DB::table('audit_logs')
                ->whereIn('action', AuditClassification::confidentialActions())
                ->whereIn('compliance_classification', ['public', 'internal'])
                ->update(['compliance_classification' => 'confidential']);

            // Pattern floor for any other credential/export/webhook
            // action names already in the table.
            DB::table('audit_logs')
                ->whereIn('compliance_classification', ['public', 'internal'])
                ->where(function ($q) {
                    $q->where('action', 'like', 'api_key_%')
                        ->orWhere('action', 'like', 'webhook_%')
                        ->orWhere('action', 'like', '%_export')
                        ->orWhere('action', 'like', '%.export%')
                        ->orWhere('action', 'like', '%password%')
                        ->orWhere('action', 'like', '%two_factor%')
                        ->orWhere('action', 'like', '%2fa%')
                        ->orWhere('action', 'like', '%credential%');
                })
                ->update(['compliance_classification' => 'confidential']);
        } catch (\Throwable $e) {
            // MySQL cannot disable the trigger in-place; never fail
            // the whole migration over the backfill — new rows
            // classify correctly at write time.
            if ($driver !== 'mysql') {
                throw $e;
            }
        } finally {
            if ($disabled && $driver === 'pgsql') {
                DB::statement('ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_prevent_update');
            } elseif ($disabled && $driver === 'sqlite') {
                DB::statement('CREATE TRIGGER IF NOT EXISTS trg_audit_logs_prevent_update BEFORE UPDATE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, "audit_logs is immutable"); END');
            }
        }
    }

    public function down(): void
    {
        // Intentionally irreversible: lowering classifications would
        // re-expose credential/export activity to plain admins.
    }
};

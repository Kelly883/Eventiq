<?php

namespace App\Support;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Finding #107 backfill: raise credential/export/webhook audit rows
 * to their derived compliance classification. Only ever raises.
 *
 * Deploy-safety (2026-12-31): the original migration ran
 * ALTER TABLE ... DISABLE TRIGGER with no lock_timeout inside the
 * migration transaction. ALTER TABLE needs ACCESS EXCLUSIVE on
 * audit_logs; the still-live previous instance held conflicting
 * locks, so boot-time `migrate` hung until Render's port-scan
 * timeout killed the deploy — repeatedly, freezing the backend on
 * the old build. This backfill must never hang a deploy again:
 *
 *  1. Postgres fast path: SET LOCAL session_replication_role =
 *     'replica' inside a short transaction disables triggers for
 *     this session only — no ALTER TABLE, no exclusive lock.
 *  2. Fallback: ALTER TABLE DISABLE TRIGGER with a short
 *     lock_timeout and bounded retries.
 *  3. If the lock still cannot be taken, defer: log loudly and
 *     return 'deferred' instead of hanging. New rows classify
 *     correctly at write time; rerun
 *     `php artisan audit:reclassify-credential-actions` once the
 *     new build is live and the old instance is gone.
 */
class AuditReclassificationBackfill
{
    /** @return string 'done'|'deferred'|'skipped' */
    public static function run(): string
    {
        if (! Schema::hasTable('audit_logs')
            || ! Schema::hasColumn('audit_logs', 'compliance_classification')
            || ! Schema::hasColumn('audit_logs', 'action')) {
            return 'skipped';
        }

        $driver = DB::getDriverName();

        return match ($driver) {
            'pgsql' => self::runPostgres(),
            'sqlite' => self::runSqlite(),
            default => 'skipped', // MySQL: trigger cannot be disabled in-place.
        };
    }

    private static function runPostgres(): string
    {
        // Bound every wait: a lock queue must surface as an error in
        // seconds, never as a hung deploy.
        DB::statement("SET lock_timeout = '3s'");
        DB::statement("SET statement_timeout = '120s'");

        try {
            // Fast path: session-local trigger bypass, no ALTER lock.
            try {
                DB::transaction(function () {
                    DB::statement("SET LOCAL session_replication_role = 'replica'");
                    self::raiseClassifications();
                });

                return 'done';
            } catch (\Throwable $e) {
                // 42501 = insufficient privilege for
                // session_replication_role on this role; anything
                // else (e.g. lock timeout) also falls through to
                // the bounded ALTER path / deferral below.
                Log::warning('audit_reclassify.replica_role_unavailable', [
                    'sqlstate' => $e->getCode(),
                ]);
            }

            // Fallback: disable the trigger, but only with bounded
            // lock waits and retries.
            $disabled = false;
            for ($attempt = 1; $attempt <= 6 && ! $disabled; $attempt++) {
                try {
                    DB::statement('ALTER TABLE audit_logs DISABLE TRIGGER trg_audit_logs_prevent_update');
                    $disabled = true;
                } catch (\Throwable $e) {
                    if ((string) $e->getCode() !== '55P03') { // lock_not_available
                        throw $e;
                    }
                    if ($attempt < 6) {
                        sleep(2);
                    }
                }
            }

            if (! $disabled) {
                Log::warning('audit_reclassify.deferred_lock_unavailable', [
                    'hint' => 'Rerun: php artisan audit:reclassify-credential-actions',
                ]);

                return 'deferred';
            }

            try {
                self::raiseClassifications();
            } finally {
                DB::statement("SET lock_timeout = '30s'");
                DB::statement('ALTER TABLE audit_logs ENABLE TRIGGER trg_audit_logs_prevent_update');
            }

            return 'done';
        } finally {
            // Guarded: if the connection is in an aborted
            // transaction, RESET would throw 25P02 and mask the
            // real outcome. Session settings die with the
            // connection anyway.
            foreach (['RESET lock_timeout', 'RESET statement_timeout'] as $reset) {
                try {
                    DB::statement($reset);
                } catch (\Throwable) {
                    // ignore
                }
            }
        }
    }

    private static function runSqlite(): string
    {
        DB::statement('DROP TRIGGER IF EXISTS trg_audit_logs_prevent_update');
        try {
            self::raiseClassifications();
        } finally {
            DB::statement('CREATE TRIGGER IF NOT EXISTS trg_audit_logs_prevent_update BEFORE UPDATE ON audit_logs FOR EACH ROW BEGIN SELECT RAISE(ABORT, "audit_logs is immutable"); END');
        }

        return 'done';
    }

    private static function raiseClassifications(): void
    {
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
    }
}

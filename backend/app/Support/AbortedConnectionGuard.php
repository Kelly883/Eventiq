<?php

namespace App\Support;

use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * Detect and clear an aborted-transaction connection state
 * inherited from upstream.
 *
 * Production 2026-12-27/28 (become-organizer, then create-event):
 * requests 500ed with SQLSTATE 25P02 on statements that did not
 * cause it — the connection arrived at the controller already
 * inside an aborted Postgres transaction. Shapes seen:
 *  - an outer transaction plus a swallowed DB error upstream
 *    (best-effort write), poisoning every later statement;
 *  - a pooled server connection (Neon pooler) returned in aborted
 *    state while Laravel believes transaction level 0.
 *
 * A healthy outer transaction is left alone — callers then nest
 * via savepoint as before. Only an ABORTED state is rolled back:
 * it can never commit, so clearing it loses nothing and is the
 * only way forward. The primary error that poisoned the state is
 * not visible here by construction; best-effort writers log their
 * own SQLSTATE/query (see BearerTokenAuth, PlatformSettings,
 * AuditLogService, AuditLogger) and this guard logs the context
 * plus the recent query trail when the query log is enabled.
 */
class AbortedConnectionGuard
{
    public static function clear(string $context, ?string $userId = null): void
    {
        if (DB::connection()->getDriverName() !== 'pgsql') {
            return;
        }
        $level = DB::transactionLevel();
        try {
            if ($level > 0) {
                DB::statement('SAVEPOINT aborted_state_probe');
                DB::statement('RELEASE SAVEPOINT aborted_state_probe');
            } else {
                // Inherited HEALTHY open transaction (pooled server
                // connection returned mid-transaction): SELECT 1
                // passes, Laravel level is 0, so the controller's
                // BEGIN becomes a no-op warning and any swallowed
                // failure inside poisons the whole request with
                // 25P02 (publish, prod 2026-12-28). An assigned
                // xid at level 0 proves server-side transaction
                // state we do not own: roll it back + reconnect.
                $xid = DB::selectOne(
                    'SELECT pg_current_xact_id_if_assigned() AS xid'
                )?->xid;
                if ($xid !== null) {
                    Log::warning('db.inherited_transaction_cleared', [
                        'context' => $context,
                        'user_id' => $userId,
                        'xid' => (string) $xid,
                    ]);
                    try {
                        DB::connection()->getPdo()->exec('ROLLBACK');
                    } catch (\Throwable) {
                    }
                    DB::reconnect();
                    DB::select('SELECT 1');
                }
            }
        } catch (QueryException $e) {
            $state = (string) ($e->errorInfo[0] ?? $e->getCode());
            if ($state !== '25P02') {
                throw $e;
            }
            Log::warning('db.aborted_connection_cleared', [
                'context' => $context,
                'user_id' => $userId,
                'transaction_level' => $level,
                'error' => $e->getMessage(),
                'recent_queries' => array_slice(array_column(
                    DB::connection()->getQueryLog(), 'query'
                ), -8),
            ]);
            if ($level > 0) {
                while (DB::transactionLevel() > 0) {
                    DB::rollBack();
                }
            } else {
                // Laravel level 0 but server-side aborted: raw
                // ROLLBACK clears it before discarding.
                try {
                    DB::connection()->getPdo()->exec('ROLLBACK');
                } catch (\Throwable) {
                }
            }
            // Discard the connection outright: a rolled-back
            // aborted transaction can still leave PDO/pooler
            // prepared-statement state that re-poisons the next
            // query (observed PG16: SELECT 1 probe ok, next
            // select 25P02).
            DB::reconnect();
            DB::select('SELECT 1'); // prove healthy before proceeding
        }
    }
}

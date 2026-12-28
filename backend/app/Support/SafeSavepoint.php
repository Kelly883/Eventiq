<?php

namespace App\Support;

use Illuminate\Database\QueryException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;

/**
 * True savepoint recovery for best-effort writes inside a caller's
 * transaction.
 *
 * Why not nested DB::transaction()? Laravel's nested transaction
 * (a) skips the savepoint rollback entirely on concurrency errors
 * (handleTransactionException decrements the level and rethrows
 * DeadlockException, leaving the outer transaction aborted), and
 * (b) desyncs its level counter when the rollback itself fails,
 * so every later statement 25P02s. Production 2026-12-28 publish:
 * analytics + calendar best-effort steps both logged 25P02 and the
 * essential ticket_tiers insert then failed 25P02.
 *
 * Explicit SAVEPOINT / ROLLBACK TO SAVEPOINT / RELEASE keeps the
 * primary error visible in the log and restores the outer
 * transaction to a usable state. If the transaction was ALREADY
 * aborted before the savepoint could be established, no savepoint
 * can recover it — that is logged distinctly
 * (savepoint_establish_failed) and the caller's whole-transaction
 * retry is the recovery path.
 */
class SafeSavepoint
{
    public static function run(string $step, callable $fn, array $context = []): mixed
    {
        $connection = DB::connection();
        $inTransaction = $connection->transactionLevel() > 0
            && in_array($connection->getDriverName(), ['pgsql', 'sqlite'], true);

        if (! $inTransaction) {
            try {
                return $fn();
            } catch (\Throwable $e) {
                self::logFailure($step, $e, $context, false);

                return null;
            }
        }

        $name = 'be_' . bin2hex(random_bytes(6));
        try {
            DB::statement("SAVEPOINT {$name}");
        } catch (\Throwable $e) {
            // Already aborted before we could establish a savepoint:
            // nothing here can recover the outer transaction.
            Log::warning('best_effort.savepoint_establish_failed', array_merge($context, [
                'step' => $step,
                'sqlstate' => self::sqlstate($e),
                'error' => $e->getMessage(),
            ]));

            return null;
        }

        try {
            $result = $fn();
            DB::statement("RELEASE SAVEPOINT {$name}");

            return $result;
        } catch (\Throwable $e) {
            $recovered = false;
            try {
                DB::statement("ROLLBACK TO SAVEPOINT {$name}");
                DB::statement("RELEASE SAVEPOINT {$name}");
                $recovered = true;
            } catch (\Throwable $rollbackError) {
                Log::warning('best_effort.savepoint_rollback_failed', array_merge($context, [
                    'step' => $step,
                    'sqlstate' => self::sqlstate($rollbackError),
                    'error' => $rollbackError->getMessage(),
                ]));
            }
            self::logFailure($step, $e, $context, $recovered);

            return null;
        }
    }

    private static function logFailure(string $step, \Throwable $e, array $context, bool $recovered): void
    {
        Log::warning('best_effort.failed', array_merge($context, [
            'step' => $step,
            'recovered' => $recovered,
            'sqlstate' => self::sqlstate($e),
            'error' => $e->getMessage(),
            'sql' => $e instanceof QueryException ? $e->getSql() : null,
        ]));
    }

    private static function sqlstate(\Throwable $e): ?string
    {
        return $e instanceof \PDOException
            ? (string) ($e->errorInfo[0] ?? $e->getCode())
            : null;
    }
}

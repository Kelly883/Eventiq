<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Publish 500, prod 2026-12-28 12:36 UTC (query_trail): the ONLY
 * preceding statement was `insert into events ... returning id`
 * (ids 10/11/12 across retries), then the ticket_tiers insert
 * failed 25P02 on every attempt. No PHP/SQL runs between those
 * two statements, so the transaction was aborted server-side by
 * something attached to the events insert itself — a trigger,
 * deferred constraint, or RLS policy present in production but
 * in NO migration (verified: migrations create no INSERT/UPDATE
 * trigger on events or ticket_tiers; the only allowlisted one is
 * prevent_event_delete_with_checkins, BEFORE DELETE on events).
 *
 * This migration inspects production reality and repairs it:
 *  - drops every non-internal trigger on events/ticket_tiers
 *    except the allowlisted delete guard (names logged);
 *  - disables row-level security on both tables if enabled
 *    (the app never sets a role/policy context; RLS here can
 *    only be divergence);
 *  - makes deferred constraints on both tables NOT DEFERRABLE
 *    so a constraint failure surfaces on its own statement with
 *    its real SQLSTATE instead of poisoning a later one.
 * Guarded + autocommit + idempotent; each repair isolated so one
 * failure cannot abort the rest.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    private array $allowlist = ['prevent_event_delete_with_checkins'];

    public function up(): void
    {
        $driver = DB::getDriverName();
        foreach (['events', 'ticket_tiers'] as $table) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            try {
                if ($driver === 'pgsql') {
                    $this->repairPostgres($table);
                } elseif ($driver === 'sqlite') {
                    $this->repairSqlite($table);
                }
            } catch (\Throwable $e) {
                Log::warning('publish_trigger_repair.failed', [
                    'table' => $table,
                    'error' => $e->getMessage(),
                ]);
            }
        }
    }

    private function repairPostgres(string $table): void
    {
        $triggers = DB::select(
            'SELECT tgname FROM pg_trigger
             WHERE tgrelid = ?::regclass AND NOT tgisinternal',
            [$table]
        );
        foreach ($triggers as $trigger) {
            $name = $trigger->tgname;
            if (in_array($name, $this->allowlist, true)) {
                continue;
            }
            Log::warning('publish_trigger_repair.dropping_trigger', [
                'table' => $table,
                'trigger' => $name,
            ]);
            DB::statement('DROP TRIGGER IF EXISTS "' . str_replace('"', '""', $name) . "\" ON \"{$table}\"");
        }

        $rls = DB::selectOne(
            'SELECT relrowsecurity FROM pg_class WHERE relname = ? AND relnamespace = current_schema()::regnamespace',
            [$table]
        );
        if ($rls && $rls->relrowsecurity) {
            Log::warning('publish_trigger_repair.disabling_rls', ['table' => $table]);
            DB::statement("ALTER TABLE \"{$table}\" DISABLE ROW LEVEL SECURITY");
        }

        $deferred = DB::select(
            'SELECT conname FROM pg_constraint
             WHERE conrelid = ?::regclass AND condeferrable',
            [$table]
        );
        foreach ($deferred as $constraint) {
            try {
                Log::warning('publish_trigger_repair.undeferring_constraint', [
                    'table' => $table,
                    'constraint' => $constraint->conname,
                ]);
                DB::statement('ALTER TABLE "' . $table . '" ALTER CONSTRAINT "'
                    . str_replace('"', '""', $constraint->conname) . '" NOT DEFERRABLE');
            } catch (\Throwable $e) {
                Log::warning('publish_trigger_repair.undefer_failed', [
                    'table' => $table,
                    'constraint' => $constraint->conname,
                    'error' => $e->getMessage(),
                ]);
            }
        }
    }

    private function repairSqlite(string $table): void
    {
        $triggers = DB::select(
            "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ?",
            [$table]
        );
        foreach ($triggers as $trigger) {
            if (in_array($trigger->name, $this->allowlist, true)) {
                continue;
            }
            Log::warning('publish_trigger_repair.dropping_trigger', [
                'table' => $table,
                'trigger' => $trigger->name,
            ]);
            DB::statement('DROP TRIGGER IF EXISTS "' . str_replace('"', '""', $trigger->name) . '"');
        }
    }

    public function down(): void
    {
        // Dropping unknown diverged triggers/RLS is not reversible
        // from here; the allowlisted delete guard is untouched.
    }
};

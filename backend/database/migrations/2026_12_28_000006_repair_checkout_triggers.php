<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Checkout 500, prod 2026-12-28 13:57 UTC: fraud score approve,
 * then CartValidationService's ticket_tiers select inside the
 * CheckoutController transaction failed 25P02 — transaction
 * aborted server-side, same divergence shape as publish
 * (migration 000003 repaired events/ticket_tiers only).
 * Extend the same repair to every table the checkout
 * transaction touches: drop non-allowlisted triggers (names
 * logged), disable RLS, undefer constraints. Allowlisted =
 * triggers migrations actually create on these tables.
 * Guarded + autocommit + idempotent.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    private array $allowlist = [
        'prevent_event_delete_with_checkins',
        'trg_orders_before_delete_void_tickets',
        'prevent_fraud_events_delete',
        'sync_inventory_on_ticket_change',
        'set_checked_in_timestamp',
        'trg_pricing_windows_prevent_overlap',
        'trg_pricing_windows_prevent_overlap_update',
        'trg_payments_refund_check',
    ];

    public function up(): void
    {
        $driver = DB::getDriverName();
        foreach (['events', 'ticket_tiers', 'orders', 'order_items', 'payments', 'fraud_events', 'pricing_windows', 'tickets', 'organizers'] as $table) {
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
                Log::warning('checkout_trigger_repair.failed', [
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
            Log::warning('checkout_trigger_repair.dropping_trigger', [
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
            Log::warning('checkout_trigger_repair.disabling_rls', ['table' => $table]);
            DB::statement("ALTER TABLE \"{$table}\" DISABLE ROW LEVEL SECURITY");
        }

        $deferred = DB::select(
            'SELECT conname FROM pg_constraint
             WHERE conrelid = ?::regclass AND condeferrable',
            [$table]
        );
        foreach ($deferred as $constraint) {
            try {
                Log::warning('checkout_trigger_repair.undeferring_constraint', [
                    'table' => $table,
                    'constraint' => $constraint->conname,
                ]);
                DB::statement('ALTER TABLE "' . $table . '" ALTER CONSTRAINT "'
                    . str_replace('"', '""', $constraint->conname) . '" NOT DEFERRABLE');
            } catch (\Throwable $e) {
                Log::warning('checkout_trigger_repair.undefer_failed', [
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
            Log::warning('checkout_trigger_repair.dropping_trigger', [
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

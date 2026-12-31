<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Corrective migration for security audit 2026-12-30 findings #76-#82.
 *
 * The historical migrations were guarded in place, but databases that
 * already ran them need the live state repaired:
 *  - #78: recreate sync_inventory_on_ticket_change scoped by
 *    event_id AND ticket_tier_id (the deployed trigger increments
 *    every tier's counters; on SQLite it also wrote into
 *    total_allocated/total_sold), then recompute
 *    total_checked_in/total_void from tickets per event+tier.
 *  - #80: ensure a unique index on payment_methods
 *    (user_id, gateway, gateway_payment_method_id) for active rows,
 *    de-duplicating first; throw if it cannot be created.
 *  - #81: ensure the ticket_tiers active-name unique index; throw
 *    (without dropping anything) if duplicate active names block it.
 *  - #82: ensure token_hash/token_encrypted exist, are backfilled
 *    from any surviving plaintext token, and carry the unique index.
 *  - #76/#77/#79: data already lost by the old destructive rebuilds
 *    cannot be restored here; if a legacy table from a guarded
 *    rebuild is still present, warn loudly for manual reconciliation.
 *
 * Every step is guarded by table/column/index existence so a fresh
 * migrate and a re-run are both safe.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        $this->warnOnLegacyTables();
        $this->repairInventoryTriggerAndCounters();
        $this->ensurePaymentMethodUnique();
        $this->ensureTicketTierUnique();
        $this->ensureDeviceTokenColumns();
    }

    public function down(): void
    {
        // Corrective only: dropping the repaired trigger/indexes would
        // reintroduce the findings, so rollback is a deliberate no-op.
    }

    private function warnOnLegacyTables(): void
    {
        foreach ([
            'audit_logs_legacy_step57',
            'inventory_adjustments_legacy_20260721',
        ] as $legacy) {
            if (Schema::hasTable($legacy)) {
                Log::warning(
                    "Security audit corrective: legacy table {$legacy} still exists with "
                    .DB::table($legacy)->count()
                    .' row(s) from a guarded rebuild. Reconcile manually; nothing was dropped.'
                );
            }
        }
    }

    private function repairInventoryTriggerAndCounters(): void
    {
        if (! Schema::hasTable('tickets') || ! Schema::hasTable('ticket_inventory')) {
            return;
        }
        foreach (['event_id', 'ticket_tier_id', 'status'] as $column) {
            if (! Schema::hasColumn('tickets', $column)) {
                return;
            }
        }
        foreach (['event_id', 'ticket_tier_id', 'total_checked_in', 'total_void'] as $column) {
            if (! Schema::hasColumn('ticket_inventory', $column)) {
                return;
            }
        }

        $driver = DB::getDriverName();
        $touchSqlite = Schema::hasColumn('ticket_inventory', 'last_updated_at')
            ? ",\n                        last_updated_at = datetime('now')" : '';
        $touchNow = Schema::hasColumn('ticket_inventory', 'last_updated_at')
            ? ",\n                            last_updated_at = NOW()" : '';
        if ($driver === 'sqlite') {
            DB::statement('DROP TRIGGER IF EXISTS sync_inventory_on_ticket_change');
            DB::statement("
                CREATE TRIGGER sync_inventory_on_ticket_change
                AFTER UPDATE OF status, event_id, ticket_tier_id ON tickets
                FOR EACH ROW
                WHEN OLD.status != NEW.status OR OLD.event_id != NEW.event_id OR OLD.ticket_tier_id != NEW.ticket_tier_id
                BEGIN
                    UPDATE ticket_inventory
                    SET
                        total_checked_in = MAX(0, total_checked_in - CASE WHEN OLD.status = 'checked_in' THEN 1 ELSE 0 END),
                        total_void = MAX(0, total_void - CASE WHEN OLD.status = 'void' THEN 1 ELSE 0 END){$touchSqlite}
                    WHERE event_id = OLD.event_id AND ticket_tier_id = OLD.ticket_tier_id;

                    UPDATE ticket_inventory
                    SET
                        total_checked_in = total_checked_in + CASE WHEN NEW.status = 'checked_in' THEN 1 ELSE 0 END,
                        total_void = total_void + CASE WHEN NEW.status = 'void' THEN 1 ELSE 0 END{$touchSqlite}
                    WHERE event_id = NEW.event_id AND ticket_tier_id = NEW.ticket_tier_id;
                END
            ");
        } elseif ($driver === 'mysql') {
            DB::unprepared('DROP TRIGGER IF EXISTS sync_inventory_on_ticket_change');
            DB::unprepared("
                CREATE TRIGGER sync_inventory_on_ticket_change
                AFTER UPDATE ON tickets
                FOR EACH ROW
                BEGIN
                    IF OLD.status <> NEW.status OR OLD.event_id <> NEW.event_id OR OLD.ticket_tier_id <> NEW.ticket_tier_id THEN
                        UPDATE ticket_inventory
                        SET
                            total_checked_in = GREATEST(0, total_checked_in - (CASE WHEN OLD.status = 'checked_in' THEN 1 ELSE 0 END)),
                            total_void = GREATEST(0, total_void - (CASE WHEN OLD.status = 'void' THEN 1 ELSE 0 END)){$touchNow}
                        WHERE event_id = OLD.event_id AND ticket_tier_id = OLD.ticket_tier_id;

                        UPDATE ticket_inventory
                        SET
                            total_checked_in = total_checked_in + (CASE WHEN NEW.status = 'checked_in' THEN 1 ELSE 0 END),
                            total_void = total_void + (CASE WHEN NEW.status = 'void' THEN 1 ELSE 0 END){$touchNow}
                        WHERE event_id = NEW.event_id AND ticket_tier_id = NEW.ticket_tier_id;
                    END IF;
                END
            ");
        } elseif ($driver === 'pgsql') {
            DB::unprepared('DROP TRIGGER IF EXISTS sync_inventory_on_ticket_change ON tickets');
            DB::unprepared("
                CREATE OR REPLACE FUNCTION sync_inventory_on_ticket_change_func()
                RETURNS trigger AS \$\$
                BEGIN
                    IF OLD.status <> NEW.status OR OLD.event_id <> NEW.event_id OR OLD.ticket_tier_id <> NEW.ticket_tier_id THEN
                        UPDATE ticket_inventory
                        SET
                            total_checked_in = GREATEST(0, total_checked_in - (CASE WHEN OLD.status = 'checked_in' THEN 1 ELSE 0 END)),
                            total_void = GREATEST(0, total_void - (CASE WHEN OLD.status = 'void' THEN 1 ELSE 0 END)){$touchNow}
                        WHERE event_id = OLD.event_id AND ticket_tier_id = OLD.ticket_tier_id;

                        UPDATE ticket_inventory
                        SET
                            total_checked_in = total_checked_in + (CASE WHEN NEW.status = 'checked_in' THEN 1 ELSE 0 END),
                            total_void = total_void + (CASE WHEN NEW.status = 'void' THEN 1 ELSE 0 END){$touchNow}
                        WHERE event_id = NEW.event_id AND ticket_tier_id = NEW.ticket_tier_id;
                    END IF;
                    RETURN NEW;
                END;
                \$\$ LANGUAGE plpgsql;
            ");
            DB::unprepared('
                CREATE TRIGGER sync_inventory_on_ticket_change
                AFTER UPDATE ON tickets
                FOR EACH ROW
                EXECUTE FUNCTION sync_inventory_on_ticket_change_func()
            ');
        }

        // Recompute the inflated counters from the tickets themselves,
        // per event+tier (tickets carry no pricing_window_id, so window
        // rows of a tier share the tier count, matching the trigger).
        DB::statement("
            UPDATE ticket_inventory
            SET
                total_checked_in = (
                    SELECT COUNT(*) FROM tickets
                    WHERE tickets.event_id = ticket_inventory.event_id
                      AND tickets.ticket_tier_id = ticket_inventory.ticket_tier_id
                      AND tickets.status = 'checked_in'
                ),
                total_void = (
                    SELECT COUNT(*) FROM tickets
                    WHERE tickets.event_id = ticket_inventory.event_id
                      AND tickets.ticket_tier_id = ticket_inventory.ticket_tier_id
                      AND tickets.status = 'void'
                )
        ");
    }

    private function ensurePaymentMethodUnique(): void
    {
        if (! Schema::hasTable('payment_methods')
            || ! Schema::hasColumn('payment_methods', 'gateway_payment_method_id')) {
            return;
        }

        foreach ([
            'idx_pm_user_gateway_token_active',
            'idx_payment_methods_user_gateway_token',
            'payment_methods_user_id_gateway_gateway_payment_method_id_unique',
        ] as $existing) {
            if (Schema::hasIndex('payment_methods', $existing)) {
                return;
            }
        }

        if (Schema::hasColumn('payment_methods', 'deleted_at')) {
            $groups = DB::table('payment_methods')
                ->whereNull('deleted_at')
                ->whereNotNull('gateway_payment_method_id')
                ->select('user_id', 'gateway', 'gateway_payment_method_id')
                ->groupBy('user_id', 'gateway', 'gateway_payment_method_id')
                ->havingRaw('COUNT(*) > 1')
                ->get();
            foreach ($groups as $group) {
                $keep = DB::table('payment_methods')
                    ->where('user_id', $group->user_id)
                    ->where('gateway', $group->gateway)
                    ->where('gateway_payment_method_id', $group->gateway_payment_method_id)
                    ->whereNull('deleted_at')
                    ->orderByDesc('updated_at')
                    ->orderByDesc('created_at')
                    ->value('id');
                DB::table('payment_methods')
                    ->where('user_id', $group->user_id)
                    ->where('gateway', $group->gateway)
                    ->where('gateway_payment_method_id', $group->gateway_payment_method_id)
                    ->whereNull('deleted_at')
                    ->where('id', '!=', $keep)
                    ->update(['deleted_at' => now(), 'is_default' => false, 'updated_at' => now()]);
            }
        }

        $index = 'idx_payment_methods_user_gateway_token';
        if (DB::getDriverName() === 'mysql') {
            DB::statement(
                "CREATE UNIQUE INDEX {$index} ON payment_methods "
                .'(user_id, gateway, gateway_payment_method_id, deleted_at)'
            );
        } else {
            DB::statement(
                "CREATE UNIQUE INDEX IF NOT EXISTS {$index} ON payment_methods "
                .'(user_id, gateway, gateway_payment_method_id) WHERE deleted_at IS NULL'
            );
        }

        if (! Schema::hasIndex('payment_methods', $index)) {
            throw new RuntimeException(
                "payment_methods unique index {$index} could not be created (finding #80)."
            );
        }
    }

    private function ensureTicketTierUnique(): void
    {
        if (! Schema::hasTable('ticket_tiers')) {
            return;
        }
        $index = 'ticket_tiers_event_name_deleted_at_unique';
        if (Schema::hasIndex('ticket_tiers', $index)) {
            return;
        }
        if (! Schema::hasColumn('ticket_tiers', 'deleted_at')) {
            Schema::table('ticket_tiers', function (Blueprint $table) {
                $table->softDeletes();
            });
        }

        $duplicates = DB::table('ticket_tiers')
            ->whereNull('deleted_at')
            ->select('event_id', 'name')
            ->groupBy('event_id', 'name')
            ->havingRaw('COUNT(*) > 1')
            ->count();
        if ($duplicates > 0) {
            throw new RuntimeException(
                "ticket_tiers unique index refused: {$duplicates} duplicate active "
                .'(event_id, name) group(s) exist (finding #81). De-duplicate tier '
                .'names, then re-run; no constraint was dropped.'
            );
        }

        if (DB::getDriverName() === 'mysql') {
            Schema::table('ticket_tiers', function (Blueprint $table) use ($index) {
                $table->unique(['event_id', 'name', 'deleted_at'], $index);
            });
        } else {
            DB::statement(
                "CREATE UNIQUE INDEX {$index} ON ticket_tiers (event_id, name) "
                .'WHERE deleted_at IS NULL'
            );
        }

        if (! Schema::hasIndex('ticket_tiers', $index)) {
            throw new RuntimeException(
                "ticket_tiers unique index {$index} could not be created (finding #81)."
            );
        }
    }

    private function ensureDeviceTokenColumns(): void
    {
        if (! Schema::hasTable('push_notification_devices')) {
            return;
        }

        Schema::table('push_notification_devices', function (Blueprint $table) {
            if (! Schema::hasColumn('push_notification_devices', 'token_hash')) {
                $table->string('token_hash', 64)->nullable();
            }
            if (! Schema::hasColumn('push_notification_devices', 'token_encrypted')) {
                $table->text('token_encrypted')->nullable();
            }
        });

        if (Schema::hasColumn('push_notification_devices', 'token')) {
            DB::table('push_notification_devices')
                ->whereNotNull('token')
                ->where('token', '!=', '')
                ->where(function ($query) {
                    $query->whereNull('token_hash')->orWhereNull('token_encrypted');
                })
                ->orderBy('id')
                ->chunkById(200, function ($rows) {
                    foreach ($rows as $row) {
                        $updates = [];
                        if (empty($row->token_hash)) {
                            $updates['token_hash'] = hash('sha256', $row->token);
                        }
                        if (empty($row->token_encrypted)) {
                            $updates['token_encrypted'] = Crypt::encryptString($row->token);
                        }
                        if ($updates !== []) {
                            DB::table('push_notification_devices')
                                ->where('id', $row->id)
                                ->update($updates);
                        }
                    }
                });
        }

        $groups = DB::table('push_notification_devices')
            ->whereNotNull('token_hash')
            ->select('token_hash')
            ->groupBy('token_hash')
            ->havingRaw('COUNT(*) > 1')
            ->get();
        $hasDeletedAt = Schema::hasColumn('push_notification_devices', 'deleted_at');
        foreach ($groups as $group) {
            $keep = DB::table('push_notification_devices')
                ->where('token_hash', $group->token_hash)
                ->orderByDesc('updated_at')
                ->orderByDesc('created_at')
                ->value('id');
            $updates = ['token_hash' => null, 'token_encrypted' => null];
            if ($hasDeletedAt) {
                $updates['deleted_at'] = now();
            }
            DB::table('push_notification_devices')
                ->where('token_hash', $group->token_hash)
                ->where('id', '!=', $keep)
                ->update($updates);
        }

        $index = 'push_notification_devices_token_hash_unique';
        if (! Schema::hasIndex('push_notification_devices', $index)) {
            Schema::table('push_notification_devices', function (Blueprint $table) use ($index) {
                $table->unique('token_hash', $index);
            });
        }
        if (! Schema::hasIndex('push_notification_devices', $index)) {
            throw new RuntimeException(
                "push_notification_devices unique index {$index} could not be created (finding #82)."
            );
        }
    }
};

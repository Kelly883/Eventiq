<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * PRD steps 76-80 schema integrity (admin/audit/offline/preferences/API).
 * The hardened schema already covers nearly everything (snake_case
 * equivalents, encrypted device tokens, organizer-owned api_keys/webhooks,
 * computed ticket_inventory.is_low_stock accessor). Verified missing on a
 * fresh migrate, added here as indexes only (no FK/PK/NOT NULL changes,
 * orphan-safe):
 *  - step 76: users(role,status,created_at), payouts(status,created_at)
 *  - step 77: audit_logs(target_id) — existing composites lead with
 *    target_type/user_id/action, so target-only lookups were unindexed
 *  - step 78: push_notification_devices(user_id,token_hash) — token_hash
 *    is the live token column (plaintext token dropped/nullable legacy),
 *    tickets(user_id,event_id)
 * Autocommit + IF NOT EXISTS / catalog-guarded so a rerun after a partial
 * apply resumes; no DDL error is swallowed inside a transaction.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    /** @var array<string, array{0:string,1:string[]}> index => [table, columns] */
    private array $indexes = [
        'idx_users_role_status_created_at' => ['users', ['role', 'status', 'created_at']],
        'idx_payouts_status_created_at' => ['payouts', ['status', 'created_at']],
        'audit_logs_target_id_index' => ['audit_logs', ['target_id']],
        'idx_push_devices_user_token_hash' => ['push_notification_devices', ['user_id', 'token_hash']],
        'idx_tickets_user_event' => ['tickets', ['user_id', 'event_id']],
    ];

    public function up(): void
    {
        foreach ($this->indexes as $name => [$table, $columns]) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            foreach ($columns as $column) {
                if (! Schema::hasColumn($table, $column)) {
                    continue 2;
                }
            }
            $cols = implode(', ', $columns);
            $driver = DB::getDriverName();
            if (in_array($driver, ['pgsql', 'sqlite'], true)) {
                DB::statement("CREATE INDEX IF NOT EXISTS {$name} ON {$table} ({$cols})");
            } elseif ($driver === 'mysql' && ! $this->mysqlIndexExists($table, $name)) {
                DB::statement("CREATE INDEX {$name} ON {$table} ({$cols})");
            }
        }
    }

    public function down(): void
    {
        foreach ($this->indexes as $name => [$table]) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            $driver = DB::getDriverName();
            if (in_array($driver, ['pgsql', 'sqlite'], true)) {
                DB::statement("DROP INDEX IF EXISTS {$name}");
            } elseif ($driver === 'mysql' && $this->mysqlIndexExists($table, $name)) {
                DB::statement("DROP INDEX {$name} ON {$table}");
            }
        }
    }

    private function mysqlIndexExists(string $table, string $name): bool
    {
        return DB::selectOne(
            'SELECT 1 AS x FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?',
            [$table, $name]
        ) !== null;
    }
};

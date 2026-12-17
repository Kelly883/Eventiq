<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Fix push_notification_history key types:
 *
 * - device_id was created with foreignId() (bigint) but
 *   push_notification_devices.id is a UUID. SQLite tolerated the
 *   mismatch; MySQL/Postgres reject or break on it. Recreate as
 *   uuid/string with an FK (nullOnDelete).
 * - template_id was uuid()->constrained(), which does not actually
 *   create a foreign key. Add the FK (nullOnDelete).
 * - user_id was NOT NULL, but sends to unknown tokens legitimately
 *   have no user; make it nullable (FK cascade kept).
 *
 * Existing rows: device_id values that do not match an existing
 * device UUID (i.e. the old bigint values) are nulled, as are
 * template_id/user_id values pointing at missing rows, so the new
 * foreign keys can be added without losing history rows.
 */
return new class extends Migration
{
    // Match the convention of the other push/delivery migrations:
    // on managed PostgreSQL a failed statement aborts the whole
    // implicit transaction, so opt out of the wrapper.
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('push_notification_history')) {
            $this->createHistoryTable('push_notification_history');

            return;
        }

        match (DB::getDriverName()) {
            'sqlite' => $this->rebuildSqlite(),
            'mysql' => $this->fixMySql(),
            default => $this->fixPostgreSql(),
        };
    }

    public function down(): void
    {
        if (! Schema::hasTable('push_notification_history')) {
            return;
        }

        // Lossy by necessity: rows with a null user_id (unknown-token
        // sends) cannot exist under the old NOT NULL schema, and UUID
        // device_ids cannot be represented in the old bigint column.
        if (DB::getDriverName() === 'sqlite') {
            $this->rebuildSqlite(legacy: true);

            return;
        }

        $this->dropForeignKeys();
        DB::table('push_notification_history')->whereNull('user_id')->delete();
        DB::table('push_notification_history')->update(['device_id' => null]);

        if (DB::getDriverName() === 'pgsql') {
            // Postgres cannot cast uuid -> bigint automatically; values
            // were nulled above, so convert with USING NULL.
            DB::statement('ALTER TABLE push_notification_history ALTER COLUMN user_id SET NOT NULL');
            DB::statement('ALTER TABLE push_notification_history ALTER COLUMN device_id TYPE bigint USING NULL');
        } else {
            Schema::table('push_notification_history', function (Blueprint $table) {
                $table->uuid('user_id')->nullable(false)->change();
                $table->unsignedBigInteger('device_id')->nullable()->change();
            });
        }

        try {
            Schema::table('push_notification_history', function (Blueprint $table) {
                $table->foreign('user_id')->references('id')->on('users')->cascadeOnDelete();
            });
        } catch (\Throwable) {
            // Best effort: the legacy schema was itself inconsistent
            // (bigint device_id FK to a UUID primary key).
        }
    }

    private function createHistoryTable(string $table): void
    {
        Schema::create($table, function (Blueprint $blueprint) {
            $blueprint->id();
            $blueprint->foreignUuid('user_id')->nullable()->constrained('users')->cascadeOnDelete();
            $blueprint->foreignUuid('device_id')->nullable()->constrained('push_notification_devices')->nullOnDelete();
            $blueprint->foreignUuid('template_id')->nullable()->constrained('push_notification_templates')->nullOnDelete();
            $blueprint->string('title');
            $blueprint->text('body');
            $blueprint->json('data')->nullable();
            $blueprint->string('status')->default('pending');
            $blueprint->timestamp('sent_at')->nullable();
            $blueprint->timestamp('delivered_at')->nullable();
            $blueprint->timestamp('opened_at')->nullable();
            $blueprint->text('error_message')->nullable();
            $blueprint->json('gateway_response')->nullable();
            $blueprint->timestamps();

            $blueprint->index(['user_id', 'status']);
            $blueprint->index(['device_id', 'sent_at']);
        });
    }

    private function rebuildSqlite(bool $legacy = false): void
    {
        DB::statement('PRAGMA foreign_keys = OFF');

        try {
            DB::transaction(function () use ($legacy) {
                if ($legacy) {
                    DB::table('push_notification_history')->whereNull('user_id')->delete();
                    Schema::create('push_notification_history_new', function (Blueprint $table) {
                        $table->id();
                        $table->uuid('user_id');
                        $table->foreign('user_id')->references('id')->on('users')->cascadeOnDelete();
                        $table->foreignId('device_id')->nullable()->constrained('push_notification_devices')->nullOnDelete();
                        $table->uuid('template_id')->nullable();
                        $table->string('title');
                        $table->text('body');
                        $table->json('data')->nullable();
                        $table->string('status')->default('pending');
                        $table->timestamp('sent_at')->nullable();
                        $table->timestamp('delivered_at')->nullable();
                        $table->timestamp('opened_at')->nullable();
                        $table->text('error_message')->nullable();
                        $table->json('gateway_response')->nullable();
                        $table->timestamps();
                        $table->index(['user_id', 'status']);
                        $table->index(['device_id', 'sent_at']);
                    });
                    DB::statement(
                        'INSERT INTO push_notification_history_new
                            (id, user_id, device_id, template_id, title, body, data, status, sent_at, delivered_at, opened_at, error_message, gateway_response, created_at, updated_at)
                         SELECT id, user_id, NULL, template_id, title, body, data, status, sent_at, delivered_at, opened_at, error_message, gateway_response, created_at, updated_at
                         FROM push_notification_history'
                    );
                } else {
                    $this->createHistoryTable('push_notification_history_new');

                    $deviceExpr = Schema::hasTable('push_notification_devices')
                        ? "CASE WHEN h.device_id IS NOT NULL AND EXISTS (
                               SELECT 1 FROM push_notification_devices d
                               WHERE d.id = CAST(h.device_id AS TEXT)
                           ) THEN CAST(h.device_id AS TEXT) ELSE NULL END"
                        : 'NULL';
                    $templateExpr = Schema::hasTable('push_notification_templates')
                        ? "CASE WHEN h.template_id IS NOT NULL AND EXISTS (
                               SELECT 1 FROM push_notification_templates t
                               WHERE t.id = CAST(h.template_id AS TEXT)
                           ) THEN CAST(h.template_id AS TEXT) ELSE NULL END"
                        : 'NULL';
                    $userExpr = Schema::hasTable('users')
                        ? "CASE WHEN h.user_id IS NOT NULL AND EXISTS (
                               SELECT 1 FROM users u WHERE u.id = CAST(h.user_id AS TEXT)
                           ) THEN CAST(h.user_id AS TEXT) ELSE NULL END"
                        : 'h.user_id';

                    DB::statement(
                        "INSERT INTO push_notification_history_new
                            (id, user_id, device_id, template_id, title, body, data, status, sent_at, delivered_at, opened_at, error_message, gateway_response, created_at, updated_at)
                         SELECT h.id, {$userExpr}, {$deviceExpr}, {$templateExpr},
                                h.title, h.body, h.data, h.status, h.sent_at, h.delivered_at,
                                h.opened_at, h.error_message, h.gateway_response, h.created_at, h.updated_at
                         FROM push_notification_history h"
                    );
                }

                Schema::drop('push_notification_history');
                Schema::rename('push_notification_history_new', 'push_notification_history');
            });
        } finally {
            DB::statement('PRAGMA foreign_keys = ON');
        }
    }

    private function fixMySql(): void
    {
        $this->dropForeignKeys();

        Schema::table('push_notification_history', function (Blueprint $table) {
            $table->char('user_id', 36)->nullable()->change();
            $table->char('device_id', 36)->nullable()->change();
            $table->char('template_id', 36)->nullable()->change();
        });

        $this->nullOrphans();
        $this->addForeignKeys();
    }

    private function fixPostgreSql(): void
    {
        $this->dropForeignKeys();

        // On PostgreSQL the devices table was never rebuilt, so its id
        // is still bigint while the model (HasUuids) and the SQLite
        // schema use UUIDs. Converting only history.device_id to uuid
        // therefore fails (bigint = uuid in nullOrphans, and no FK can
        // reference a bigint PK). Convert devices.id first, mapping
        // existing history rows through the old bigint ids.
        if (Schema::hasTable('push_notification_devices')
            && $this->pgColumnType('push_notification_devices', 'id') !== 'uuid') {
            if (! Schema::hasColumn('push_notification_devices', 'id_uuid')) {
                DB::statement('ALTER TABLE push_notification_devices ADD COLUMN id_uuid uuid');
            }
            DB::statement(
                'UPDATE push_notification_devices SET id_uuid = gen_random_uuid() WHERE id_uuid IS NULL'
            );

            $historyDeviceType = $this->pgColumnType('push_notification_history', 'device_id');
            if (in_array($historyDeviceType, ['bigint', 'integer'], true)) {
                if (! Schema::hasColumn('push_notification_history', 'device_uuid')) {
                    DB::statement('ALTER TABLE push_notification_history ADD COLUMN device_uuid uuid');
                }
                DB::statement(
                    'UPDATE push_notification_history h SET device_uuid = d.id_uuid
                     FROM push_notification_devices d WHERE d.id = h.device_id'
                );
                DB::statement('ALTER TABLE push_notification_history DROP COLUMN device_id');
                DB::statement('ALTER TABLE push_notification_history RENAME COLUMN device_uuid TO device_id');
            }

            $pk = DB::selectOne(
                "SELECT conname AS name FROM pg_constraint
                 WHERE conrelid = 'push_notification_devices'::regclass AND contype = 'p'"
            );
            if ($pk) {
                DB::statement(
                    'ALTER TABLE push_notification_devices DROP CONSTRAINT "'
                    . str_replace('"', '', $pk->name) . '"'
                );
            }
            DB::statement('ALTER TABLE push_notification_devices DROP COLUMN id');
            DB::statement('ALTER TABLE push_notification_devices RENAME COLUMN id_uuid TO id');
            DB::statement('ALTER TABLE push_notification_devices ALTER COLUMN id SET NOT NULL');
            DB::statement('ALTER TABLE push_notification_devices ADD PRIMARY KEY (id)');
        }

        $types = collect(DB::select(
            "SELECT column_name, data_type FROM information_schema.columns
             WHERE table_name = 'push_notification_history'"
        ))->pluck('data_type', 'column_name');

        // Null out values that cannot cast to uuid before altering.
        $uuidPattern = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
        foreach (['user_id', 'device_id', 'template_id'] as $column) {
            if (($types[$column] ?? null) === 'character varying' || ($types[$column] ?? null) === 'text') {
                DB::statement(
                    "UPDATE push_notification_history SET {$column} = NULL
                     WHERE {$column} IS NOT NULL AND {$column} !~ ?",
                    [$uuidPattern]
                );
            }
        }

        foreach (['user_id', 'device_id', 'template_id'] as $column) {
            if (($types[$column] ?? null) !== 'uuid') {
                // Old bigint device_id values cannot map to device
                // UUIDs; USING NULL discards them (rows are kept).
                $using = ($types[$column] ?? null) === 'bigint' || ($types[$column] ?? null) === 'integer'
                    ? 'NULL'
                    : "{$column}::uuid";
                DB::statement(
                    "ALTER TABLE push_notification_history
                     ALTER COLUMN {$column} TYPE uuid USING {$using}"
                );
            }
            DB::statement(
                "ALTER TABLE push_notification_history ALTER COLUMN {$column} DROP NOT NULL"
            );
        }

        $this->nullOrphans();
        $this->addForeignKeys();
        DB::statement(
            'CREATE INDEX IF NOT EXISTS push_notification_history_device_id_sent_at_index
             ON push_notification_history (device_id, sent_at)'
        );
    }

    private function pgColumnType(string $table, string $column): ?string
    {
        $row = DB::selectOne(
            'SELECT data_type FROM information_schema.columns
             WHERE table_name = ? AND column_name = ?',
            [$table, $column]
        );

        return $row?->data_type;
    }

    private function nullOrphans(): void
    {
        // Portable NOT EXISTS form (works on MySQL and PostgreSQL).
        // PostgreSQL compares as text so a partially-applied earlier
        // run (mixed bigint/uuid types) cannot abort the migration.
        $cast = DB::getDriverName() === 'pgsql' ? '::text' : '';
        foreach ([
            'user_id' => 'users',
            'device_id' => 'push_notification_devices',
            'template_id' => 'push_notification_templates',
        ] as $column => $referenced) {
            if (Schema::hasTable($referenced)) {
                DB::statement(
                    "UPDATE push_notification_history SET {$column} = NULL
                     WHERE {$column} IS NOT NULL
                       AND NOT EXISTS (
                           SELECT 1 FROM {$referenced} r
                           WHERE r.id{$cast} = push_notification_history.{$column}{$cast}
                       )"
                );
            }
        }
    }

    private function addForeignKeys(): void
    {
        Schema::table('push_notification_history', function (Blueprint $table) {
            $table->foreign('user_id', 'push_history_user_fk')
                ->references('id')->on('users')->cascadeOnDelete();
            $table->foreign('device_id', 'push_history_device_fk')
                ->references('id')->on('push_notification_devices')->nullOnDelete();
            $table->foreign('template_id', 'push_history_template_fk')
                ->references('id')->on('push_notification_templates')->nullOnDelete();
        });
    }

    private function dropForeignKeys(): void
    {
        if (DB::getDriverName() === 'mysql') {
            $constraints = DB::select(
                'SELECT CONSTRAINT_NAME AS name FROM information_schema.KEY_COLUMN_USAGE
                 WHERE TABLE_SCHEMA = DATABASE()
                   AND TABLE_NAME = ?
                   AND REFERENCED_TABLE_NAME IS NOT NULL',
                ['push_notification_history']
            );
            foreach ($constraints as $constraint) {
                try {
                    DB::statement(
                        'ALTER TABLE push_notification_history DROP FOREIGN KEY `'
                        . str_replace('`', '', $constraint->name) . '`'
                    );
                } catch (\Throwable) {
                }
            }
        } elseif (DB::getDriverName() === 'pgsql') {
            $constraints = DB::select(
                "SELECT conname AS name FROM pg_constraint
                 WHERE conrelid = 'push_notification_history'::regclass AND contype = 'f'"
            );
            foreach ($constraints as $constraint) {
                try {
                    DB::statement(
                        'ALTER TABLE push_notification_history DROP CONSTRAINT "'
                        . str_replace('"', '', $constraint->name) . '"'
                    );
                } catch (\Throwable) {
                }
            }
        }
    }
};

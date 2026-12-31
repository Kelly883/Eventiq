<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    // Disable the implicit transaction wrapper for this migration.
    // On managed PostgreSQL (Render, RDS, etc.), a prior statement failure
    // in the same transaction aborts the entire transaction, causing
    // subsequent CREATE TABLE/ALTER TABLE to fail with "current transaction is aborted".
    // By opting out, each statement runs in its own autocommit transaction.
    public $withinTransaction = false;

    /**
     * Security audit 2026-12-30 finding #82: token_hash (unique NOT
     * NULL) and token_encrypted (NOT NULL) were added with no default
     * or backfill, so the migration failed on any database with an
     * existing push device row, blocking every later migration
     * (including plaintext-token hardening).
     *
     * Now both columns are added nullable, backfilled from the
     * plaintext token (sha256 hash + Crypt::encryptString, matching
     * PushNotificationDevice), duplicate hashes are de-duplicated
     * (newest row kept, older rows soft-deleted where supported), and
     * only then is the unique index on token_hash created and
     * verified. The columns stay nullable: the model deliberately
     * nulls both when a device has no token, and a unique index
     * already permits multiple NULLs on PostgreSQL/SQLite/MySQL.
     */
    public function up(): void
    {
        if (Schema::hasTable('push_notification_devices')) {
            Schema::table('push_notification_devices', function (Blueprint $table) {
                if (! Schema::hasColumn('push_notification_devices', 'token_hash')) {
                    $table->string('token_hash', 64)->nullable()->after('token');
                }
                if (! Schema::hasColumn('push_notification_devices', 'token_encrypted')) {
                    $table->text('token_encrypted')->nullable()->after('token_hash');
                }
            });

            $this->backfillDeviceTokens();
            $this->dedupeTokenHashes();

            $index = 'push_notification_devices_token_hash_unique';
            if (! Schema::hasIndex('push_notification_devices', $index)) {
                Schema::table('push_notification_devices', function (Blueprint $table) use ($index) {
                    $table->unique('token_hash', $index);
                });
            }
            if (! Schema::hasIndex('push_notification_devices', $index)) {
                throw new RuntimeException(
                    "push_notification_devices unique index {$index} could not be created; "
                    .'refusing to mark this migration run without the constraint.'
                );
            }
        }

        // Users: add devices_count for fast "has any devices" checks
        if (Schema::hasTable('users') && ! Schema::hasColumn('users', 'push_devices_count')) {
            Schema::table('users', function (Blueprint $table) {
                $table->integer('push_devices_count')->default(0);
            });
        }

        // Push templates: add is_system_template flag
        if (Schema::hasTable('push_notification_templates')
            && ! Schema::hasColumn('push_notification_templates', 'is_system_template')) {
            Schema::table('push_notification_templates', function (Blueprint $table) {
                $table->boolean('is_system_template')->default(false)->after('is_active');
            });
        }
    }

    public function down(): void
    {
        if (Schema::hasTable('push_notification_devices')) {
            $index = 'push_notification_devices_token_hash_unique';
            if (Schema::hasIndex('push_notification_devices', $index)) {
                Schema::table('push_notification_devices', function (Blueprint $table) use ($index) {
                    $table->dropUnique($index);
                });
            }
            foreach (['token_hash', 'token_encrypted'] as $column) {
                if (Schema::hasColumn('push_notification_devices', $column)) {
                    Schema::table('push_notification_devices', function (Blueprint $table) use ($column) {
                        $table->dropColumn($column);
                    });
                }
            }
        }
        if (Schema::hasTable('users') && Schema::hasColumn('users', 'push_devices_count')) {
            Schema::table('users', function (Blueprint $table) {
                $table->dropColumn('push_devices_count');
            });
        }
        if (Schema::hasTable('push_notification_templates')
            && Schema::hasColumn('push_notification_templates', 'is_system_template')) {
            Schema::table('push_notification_templates', function (Blueprint $table) {
                $table->dropColumn('is_system_template');
            });
        }
    }

    private function backfillDeviceTokens(): void
    {
        if (! Schema::hasColumn('push_notification_devices', 'token')) {
            return;
        }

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
                        // Throws without a valid APP_KEY: fail loudly
                        // rather than leave plaintext as the only copy.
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

    private function dedupeTokenHashes(): void
    {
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
            $removed = DB::table('push_notification_devices')
                ->where('token_hash', $group->token_hash)
                ->where('id', '!=', $keep)
                ->update($updates);

            if ($removed > 0) {
                Log::warning(
                    "push_notification_devices token_hash unique: retired {$removed} "
                    .'duplicate device row(s) sharing one token hash.'
                );
            }
        }
    }
};

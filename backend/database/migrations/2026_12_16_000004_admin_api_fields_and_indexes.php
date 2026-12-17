<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Admin API support columns + indexes.
 *
 * - users: suspended_by / suspended_until (suspension_reason/date exist)
 * - events: moderated_by / moderated_at / moderation_reason
 * - admin_settings: value_type + category index
 * - payments: payment_method index + (status, created_at, payment_method)
 *   composite (an earlier migration attempted the composite behind a
 *   column-exists guard that skipped it on fresh databases)
 *
 * Idempotent and driver-safe (sqlite / MySQL / Postgres): every change is
 * guarded by hasTable/hasColumn/index-exists checks. MySQL path written
 * but not executed in verification (no MySQL available locally).
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if ($this->tableExists('users')) {
            Schema::table('users', function (Blueprint $table) {
                if (! $this->columnExists('users', 'suspended_by')) {
                    $table->uuid('suspended_by')->nullable();
                }
                if (! $this->columnExists('users', 'suspended_until')) {
                    $table->timestamp('suspended_until')->nullable();
                }
            });
            // FK added separately so a missing users.id type match on some
            // legacy schema cannot block the columns themselves.
            // SQLite: adding an FK rebuilds the table and breaks with views
            // referencing it; the column alone is sufficient there.
            if (DB::getDriverName() !== 'sqlite' && $this->columnExists('users', 'suspended_by') && ! $this->foreignKeyExists('users', 'users_suspended_by_foreign')) {
                try {
                    Schema::table('users', function (Blueprint $table) {
                        $table->foreign('suspended_by')->references('id')->on('users')->nullOnDelete();
                    });
                } catch (Throwable) {
                    // Column remains usable without the FK on exotic schemas.
                }
            }
        }

        if ($this->tableExists('events')) {
            Schema::table('events', function (Blueprint $table) {
                if (! $this->columnExists('events', 'moderated_by')) {
                    $table->uuid('moderated_by')->nullable();
                }
                if (! $this->columnExists('events', 'moderated_at')) {
                    $table->timestamp('moderated_at')->nullable();
                }
                if (! $this->columnExists('events', 'moderation_reason')) {
                    $table->text('moderation_reason')->nullable();
                }
            });
            if (DB::getDriverName() !== 'sqlite' && $this->columnExists('events', 'moderated_by') && $this->tableExists('users')
                && ! $this->foreignKeyExists('events', 'events_moderated_by_foreign')) {
                try {
                    Schema::table('events', function (Blueprint $table) {
                        $table->foreign('moderated_by')->references('id')->on('users')->nullOnDelete();
                    });
                } catch (Throwable) {
                }
            }
        }

        if ($this->tableExists('admin_settings')) {
            if (! $this->columnExists('admin_settings', 'value_type')) {
                Schema::table('admin_settings', function (Blueprint $table) {
                    $table->string('value_type')->default('json');
                });
            }
            if ($this->columnExists('admin_settings', 'category')
                && ! $this->indexExists('admin_settings', 'idx_admin_settings_category')) {
                Schema::table('admin_settings', function (Blueprint $table) {
                    $table->index('category', 'idx_admin_settings_category');
                });
            }
        }

        if ($this->tableExists('payments') && $this->columnExists('payments', 'payment_method')) {
            if (! $this->indexExists('payments', 'idx_payments_payment_method')) {
                Schema::table('payments', function (Blueprint $table) {
                    $table->index('payment_method', 'idx_payments_payment_method');
                });
            }
            if ($this->columnExists('payments', 'status') && $this->columnExists('payments', 'created_at')
                && ! $this->indexExists('payments', 'idx_payments_status_created_at_payment_method')) {
                Schema::table('payments', function (Blueprint $table) {
                    $table->index(['status', 'created_at', 'payment_method'], 'idx_payments_status_created_at_payment_method');
                });
            }
        }
    }

    public function down(): void
    {
        if ($this->tableExists('payments')) {
            foreach (['idx_payments_status_created_at_payment_method', 'idx_payments_payment_method'] as $index) {
                if ($this->indexExists('payments', $index)) {
                    Schema::table('payments', fn (Blueprint $table) => $table->dropIndex($index));
                }
            }
        }

        if ($this->tableExists('admin_settings')) {
            if ($this->indexExists('admin_settings', 'idx_admin_settings_category')) {
                Schema::table('admin_settings', fn (Blueprint $table) => $table->dropIndex('idx_admin_settings_category'));
            }
            if ($this->columnExists('admin_settings', 'value_type')) {
                Schema::table('admin_settings', fn (Blueprint $table) => $table->dropColumn('value_type'));
            }
        }

        if ($this->tableExists('events')) {
            if ($this->foreignKeyExists('events', 'events_moderated_by_foreign')) {
                Schema::table('events', fn (Blueprint $table) => $table->dropForeign('events_moderated_by_foreign'));
            }
            $cols = array_filter(['moderated_by', 'moderated_at', 'moderation_reason'],
                fn ($c) => $this->columnExists('events', $c));
            if ($cols) {
                Schema::table('events', fn (Blueprint $table) => $table->dropColumn(array_values($cols)));
            }
        }

        if ($this->tableExists('users')) {
            if ($this->foreignKeyExists('users', 'users_suspended_by_foreign')) {
                Schema::table('users', fn (Blueprint $table) => $table->dropForeign('users_suspended_by_foreign'));
            }
            $cols = array_filter(['suspended_by', 'suspended_until'],
                fn ($c) => $this->columnExists('users', $c));
            if ($cols) {
                Schema::table('users', fn (Blueprint $table) => $table->dropColumn(array_values($cols)));
            }
        }
    }

    private function indexExists(string $table, string $index): bool
    {
        $driver = DB::getDriverName();

        if ($driver === 'pgsql') {
            return DB::selectOne(
                'SELECT indexname FROM pg_indexes WHERE tablename = ? AND indexname = ?',
                [$table, $index]
            ) !== null;
        }

        if ($driver === 'sqlite') {
            foreach (DB::select('PRAGMA index_list('.$table.')') as $idx) {
                if ($idx->name === $index) {
                    return true;
                }
            }

            return false;
        }

        // MySQL
        return DB::selectOne(
            'SELECT index_name FROM information_schema.statistics WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?',
            [$table, $index]
        ) !== null;
    }

    private function foreignKeyExists(string $table, string $constraint): bool
    {
        $driver = DB::getDriverName();

        try {
            if ($driver === 'pgsql') {
                return DB::selectOne(
                    'SELECT constraint_name FROM information_schema.table_constraints WHERE table_name = ? AND constraint_name = ? AND constraint_type = ?',
                    [$table, $constraint, 'FOREIGN KEY']
                ) !== null;
            }

            if ($driver === 'sqlite') {
                foreach (DB::select('PRAGMA foreign_key_list('.$table.')') as $fk) {
                    // sqlite FKs are unnamed; match by source column.
                    $column = str_contains($constraint, 'suspended_by') ? 'suspended_by' : 'moderated_by';
                    if (($fk->from ?? null) === $column) {
                        return true;
                    }
                }

                return false;
            }

            return DB::selectOne(
                'SELECT constraint_name FROM information_schema.table_constraints WHERE table_schema = DATABASE() AND table_name = ? AND constraint_name = ? AND constraint_type = ?',
                [$table, $constraint, 'FOREIGN KEY']
            ) !== null;
        } catch (Throwable) {
            return false;
        }
    }

    /**
     * Guarded introspection (favorites pattern, 2026-12-17 prod):
     * on managed Postgres an introspection statement can fail; that
     * must not abort the migration — fall back to pg_catalog /
     * information_schema, then to "absent" so guarded DDL proceeds
     * and any real collision fails loudly with its root error.
     */
    private function tableExists(string $table): bool
    {
        try {
            return Schema::hasTable($table);
        } catch (\Throwable) {
            try {
                return DB::selectOne(
                    'SELECT 1 AS x FROM pg_catalog.pg_tables WHERE schemaname = current_schema() AND tablename = ?',
                    [$table]
                ) !== null;
            } catch (\Throwable) {
                return false;
            }
        }
    }

    private function columnExists(string $table, string $column): bool
    {
        try {
            return Schema::hasColumn($table, $column);
        } catch (\Throwable) {
            try {
                return DB::selectOne(
                    'SELECT 1 AS x FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?',
                    [$table, $column]
                ) !== null;
            } catch (\Throwable) {
                return false;
            }
        }
    }

};

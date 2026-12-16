<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

/**
 * Converge the refund schema across SQLite / MySQL / PostgreSQL.
 *
 * The refund tables were only ever rebuilt as UUID-keyed on SQLite; on
 * Postgres (production, Neon) refund_requests / refund_policies /
 * refund_appeals still have bigint PKs while the models use HasUuids,
 * so creating a refund request or policy fails outright. Legacy
 * NOT NULL columns (refund_policies.name / refund_percentage,
 * refund_appeals.reason) also only exist on Postgres. This migration:
 *
 * - converts the three refund PKs to UUIDs, preserving rows and
 *   remapping every referencing column (refund_appeals.refund_request_id,
 *   refund_requests.refund_policy_id, payout_calculation_items.refund_request_id);
 * - aligns FK column types with the referenced PK type *on that driver*
 *   (events/organizers/tickets/payments are bigint on Postgres but
 *   varchar/integer on SQLite — unrelated tables are not converted);
 * - adds refund_policy_id / payment_id / currency / guest_email /
 *   policy_snapshot / processing_attempts / soft deletes, backfills
 *   refund_policy_id from the event's policy and snapshots its terms;
 * - drops legacy columns and the blanket uniques that blocked
 *   re-requests after rejection, second-event policies and multiple
 *   appeals; replaces them with partial uniques (one active refund per
 *   ticket, one active policy per event; generated-column equivalent
 *   on MySQL);
 * - makes user_id/ticket_id nullable with nullOnDelete so deleting a
 *   user/ticket no longer cascade-destroys refund history;
 * - fixes the invalid refund_method default ('original') and legacy
 *   'appealed' statuses.
 *
 * Idempotent / partial-apply safe: every step checks current state.
 * down() is lossy: UUID PK conversion is not reversed.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    private array $idMaps = [];

    public function up(): void
    {
        foreach (['refund_policies', 'refund_requests', 'refund_appeals'] as $table) {
            if (!Schema::hasTable($table)) {
                $this->createTargetTable($table, $table);
            }
        }

        $this->ensureGuestTicketNullable();

        match (DB::getDriverName()) {
            'sqlite' => $this->rebuildSqlite(),
            'mysql' => $this->fixInPlace('mysql'),
            default => $this->fixInPlace('pgsql'),
        };

        $this->backfillPolicyLinks();
    }

    public function down(): void
    {
        // Lossy: UUID primary keys and dropped legacy columns/uniques are
        // not restored. Only the additive columns/indexes are removed.
        foreach ([
            'idx_refund_requests_active_ticket_unique',
            'idx_refund_policies_active_event_unique',
        ] as $index) {
            try {
                DB::statement('DROP INDEX IF EXISTS ' . $index);
            } catch (\Throwable) {
            }
        }
        foreach ([
            'refund_requests' => ['currency', 'guest_email', 'policy_snapshot', 'processing_attempts', 'deleted_at'],
            'refund_appeals' => ['deleted_at'],
        ] as $table => $columns) {
            foreach ($columns as $column) {
                if (Schema::hasTable($table) && Schema::hasColumn($table, $column)) {
                    try {
                        Schema::table($table, fn (Blueprint $t) => $t->dropColumn($column));
                    } catch (\Throwable) {
                    }
                }
            }
        }
    }

    /**
     * Guest tickets have tickets.user_id = null (verified by email).
     * Postgres already allows that; SQLite/MySQL schemas made it
     * NOT NULL, which made the guest refund flow impossible there.
     */
    private function ensureGuestTicketNullable(): void
    {
        if (!Schema::hasTable('tickets') || !Schema::hasColumn('tickets', 'user_id')) {
            return;
        }
        $driver = DB::getDriverName();

        if ($driver === 'pgsql') {
            DB::statement('ALTER TABLE tickets ALTER COLUMN user_id DROP NOT NULL');
            return;
        }
        if ($driver === 'mysql') {
            $kind = $this->columnKind('tickets', 'user_id');
            $type = $kind === 'bigint' ? 'BIGINT UNSIGNED' : 'CHAR(36)';
            DB::statement("ALTER TABLE tickets MODIFY user_id {$type} NULL");
            return;
        }

        // SQLite: check nullability, rebuild preserving the exact schema.
        $notNull = false;
        foreach (DB::select('PRAGMA table_info(tickets)') as $col) {
            if ($col->name === 'user_id') {
                $notNull = (bool) $col->notnull;
            }
        }
        if (!$notNull) {
            return;
        }
        $createSql = DB::table('sqlite_master')->where('type', 'table')
            ->where('name', 'tickets')->value('sql');
        $indexes = DB::table('sqlite_master')->where('type', 'index')
            ->where('tbl_name', 'tickets')->whereNotNull('sql')->pluck('sql');
        // Triggers referencing tickets block the rename; save + recreate.
        $triggers = DB::table('sqlite_master')->where('type', 'trigger')
            ->whereNotNull('sql')->get(['name', 'sql'])
            ->filter(fn ($t) => str_contains($t->sql, 'tickets'));
        $newSql = preg_replace(
            '/("user_id"\s+\w+(?:\(\d+\))?)\s+not null/i',
            '$1',
            str_replace('"tickets"', '"tickets_new_refund"', $createSql),
            1
        );
        if ($newSql === $createSql) {
            return;
        }
        DB::statement('PRAGMA foreign_keys = OFF');
        try {
            DB::transaction(function () use ($newSql, $indexes, $triggers) {
                foreach ($triggers as $trigger) {
                    DB::statement('DROP TRIGGER IF EXISTS "' . $trigger->name . '"');
                }
                DB::statement($newSql);
                $cols = implode(', ', array_map(
                    fn ($c) => '"' . $c . '"',
                    Schema::getColumnListing('tickets')
                ));
                DB::statement("INSERT INTO tickets_new_refund ({$cols}) SELECT {$cols} FROM tickets");
                Schema::drop('tickets');
                Schema::rename('tickets_new_refund', 'tickets');
                foreach ($indexes as $indexSql) {
                    DB::statement($indexSql);
                }
                foreach ($triggers as $trigger) {
                    DB::statement($trigger->sql);
                }
            });
        } finally {
            DB::statement('PRAGMA foreign_keys = ON');
        }
    }

    // ------------------------------------------------------------------
    // Target schema definition
    // ------------------------------------------------------------------

    /** column => [kind, nullable, default] ; kind 'ref:table' = FK type of table.id */
    private function targetColumns(string $table): array
    {
        return match ($table) {
            'refund_policies' => [
                'event_id' => ['ref:events', true, null],
                'organizer_id' => ['ref:organizers', true, null],
                'description' => ['text', true, null],
                'refund_window_days' => ['int', false, 14],
                'refund_percentage_before_event' => ['decimal', false, 100],
                'refund_percentage_after_event_start' => ['decimal', true, null],
                'allow_refunds_after_event_start' => ['bool', false, false],
                'processing_time_business_days' => ['int', false, 3],
                'allowed_refund_methods' => ['json', true, null],
                'requires_approval' => ['bool', false, true],
                'auto_approve_threshold' => ['decimal', true, null],
                'max_refunds_per_user' => ['int', true, null],
                'refund_reasons' => ['json', true, null],
                'cancellation_policy' => ['text', true, null],
                'is_active' => ['bool', false, true],
            ],
            'refund_requests' => [
                'ticket_id' => ['ref:tickets', true, null],
                'order_id' => ['ref:orders', true, null],
                'user_id' => ['ref:users', true, null],
                'event_id' => ['ref:events', true, null],
                'refund_policy_id' => ['uuid', true, null],
                'payment_id' => ['ref:payments', true, null],
                'original_amount' => ['decimal', false, 0],
                'refund_amount' => ['decimal', false, 0],
                'requested_amount' => ['decimal', true, null],
                'approved_amount' => ['decimal', true, null],
                'refund_percentage' => ['decimal', false, 0],
                'reason' => ['string', false, 'other'],
                'explanation' => ['text', true, null],
                'refund_method' => ['string', false, 'original_payment_method'],
                'status' => ['string', false, 'pending'],
                'rejection_reason' => ['text', true, null],
                'admin_notes' => ['text', true, null],
                'approved_by' => ['ref:users', true, null],
                'approved_at' => ['timestamp', true, null],
                'reviewed_by' => ['ref:users', true, null],
                'reviewed_at' => ['timestamp', true, null],
                'processing_started_at' => ['timestamp', true, null],
                'completed_at' => ['timestamp', true, null],
                'payment_gateway_refund_id' => ['string', true, null],
                'payment_gateway_response' => ['json', true, null],
                'appeal_count' => ['int', false, 0],
                'last_appeal_at' => ['timestamp', true, null],
                'reference_number' => ['string', true, null],
                'expected_processing_days' => ['int', false, 3],
                'idempotency_key' => ['string', true, null],
                'policy_version_id' => ['string', true, null],
                'currency' => ['string', false, 'NGN'],
                'guest_email' => ['string', true, null],
                'policy_snapshot' => ['json', true, null],
                'processing_attempts' => ['int', false, 0],
            ],
            'refund_appeals' => [
                'refund_request_id' => ['uuid', false, null],
                'user_id' => ['ref:users', true, null],
                'appeal_reason' => ['text', false, ''],
                'status' => ['string', false, 'pending'],
                'reviewed_by' => ['ref:users', true, null],
                'review_notes' => ['text', true, null],
                'reviewed_at' => ['timestamp', true, null],
            ],
        };
    }

    /** [table, column, referenced table, on delete] */
    private function foreignKeys(): array
    {
        return [
            ['refund_policies', 'event_id', 'events', 'set null'],
            ['refund_policies', 'organizer_id', 'organizers', 'set null'],
            ['refund_requests', 'ticket_id', 'tickets', 'set null'],
            ['refund_requests', 'order_id', 'orders', 'set null'],
            ['refund_requests', 'user_id', 'users', 'set null'],
            ['refund_requests', 'event_id', 'events', 'set null'],
            ['refund_requests', 'refund_policy_id', 'refund_policies', 'set null'],
            ['refund_requests', 'payment_id', 'payments', 'set null'],
            ['refund_requests', 'approved_by', 'users', 'set null'],
            ['refund_requests', 'reviewed_by', 'users', 'set null'],
            ['refund_appeals', 'refund_request_id', 'refund_requests', 'cascade'],
            ['refund_appeals', 'user_id', 'users', 'set null'],
            ['refund_appeals', 'reviewed_by', 'users', 'set null'],
        ];
    }

    private function resolveKind(string $kind): string
    {
        if (str_starts_with($kind, 'ref:')) {
            return $this->pkKind(substr($kind, 4));
        }

        return $kind;
    }

    /** Normalized PK kind of a table on this driver: uuid|bigint|string */
    private function pkKind(string $table): string
    {
        if (!Schema::hasTable($table)) {
            return 'uuid';
        }

        return $this->columnKind($table, 'id') ?? 'uuid';
    }

    private function columnKind(string $table, string $column): ?string
    {
        $driver = DB::getDriverName();
        $type = null;

        if ($driver === 'sqlite') {
            foreach (DB::select("PRAGMA table_info({$table})") as $col) {
                if ($col->name === $column) {
                    $type = strtolower($col->type);
                    break;
                }
            }
        } elseif ($driver === 'pgsql') {
            $type = DB::table('information_schema.columns')
                ->where('table_schema', 'public')->where('table_name', $table)
                ->where('column_name', $column)->value('data_type');
            $type = $type ? strtolower($type) : null;
        } elseif ($driver === 'mysql') {
            $type = DB::table('information_schema.columns')
                ->whereRaw('table_schema = DATABASE()')->where('table_name', $table)
                ->where('column_name', $column)->value('column_type');
            $type = $type ? strtolower($type) : null;
        }

        if ($type === null) {
            return null;
        }

        return match (true) {
            str_contains($type, 'uuid') => 'uuid',
            str_contains($type, 'bigint') => 'bigint',
            str_contains($type, 'int') => 'bigint',
            str_contains($type, 'char') && str_contains($type, '36') => 'uuid',
            str_contains($type, 'char') || str_contains($type, 'varchar') => 'string',
            str_contains($type, 'text') => 'text',
            str_contains($type, 'json') => 'json',
            str_contains($type, 'bool') || str_contains($type, 'tinyint(1)') => 'bool',
            str_contains($type, 'numeric') || str_contains($type, 'decimal') => 'decimal',
            str_contains($type, 'timestamp') || str_contains($type, 'datetime') => 'timestamp',
            default => 'string',
        };
    }

    private function addColumn(Blueprint $table, string $name, string $kind, bool $nullable, $default): void
    {
        $col = match ($kind) {
            'uuid' => $table->uuid($name),
            'bigint' => $table->unsignedBigInteger($name),
            'int' => $table->integer($name),
            'decimal' => $table->decimal($name, 12, 2),
            'bool' => $table->boolean($name),
            'json' => $table->json($name),
            'text' => $table->text($name),
            'timestamp' => $table->timestamp($name),
            default => $table->string($name),
        };
        if ($nullable) {
            $col->nullable();
        }
        if ($default !== null) {
            $col->default($default);
        }
    }

    private function createTargetTable(string $logical, string $physical): void
    {
        Schema::create($physical, function (Blueprint $table) use ($logical) {
            $table->uuid('id')->primary();
            foreach ($this->targetColumns($logical) as $name => [$kind, $nullable, $default]) {
                $this->addColumn($table, $name, $this->resolveKind($kind), $nullable, $default);
            }
            $table->timestamps();
            if (in_array($logical, ['refund_requests', 'refund_appeals'], true)) {
                $table->softDeletes();
            }
            foreach ($this->foreignKeys() as [$t, $col, $ref, $onDelete]) {
                if ($t === $logical && Schema::hasTable($ref)) {
                    $table->foreign($col)->references('id')->on($ref)
                        ->onDelete($onDelete === 'cascade' ? 'cascade' : 'set null');
                }
            }
        });
        // SQLite index names are global: when rebuilding into a temp table
        // the old table's indexes still hold the final names, so indexes
        // are created after the rename (see rebuildSqliteTable).
        if ($physical === $logical) {
            $this->createIndexes($logical, $physical);
        }
    }

    private function createIndexes(string $logical, string $physical): void
    {
        $driver = DB::getDriverName();
        $exists = fn (string $name) => $this->indexExists($physical, $name);

        if ($logical === 'refund_requests') {
            if ($driver === 'mysql') {
                if (!Schema::hasColumn($physical, 'active_ticket_key')) {
                    DB::statement("ALTER TABLE {$physical} ADD COLUMN active_ticket_key VARCHAR(191)
                        GENERATED ALWAYS AS (CASE WHEN status IN ('pending','approved','processing')
                        AND deleted_at IS NULL THEN CAST(ticket_id AS CHAR(191)) ELSE NULL END) STORED");
                }
                if (!$exists('idx_refund_requests_active_ticket_unique')) {
                    DB::statement("CREATE UNIQUE INDEX idx_refund_requests_active_ticket_unique ON {$physical} (active_ticket_key)");
                }
            } elseif (!$exists('idx_refund_requests_active_ticket_unique')) {
                DB::statement("CREATE UNIQUE INDEX idx_refund_requests_active_ticket_unique
                    ON {$physical} (ticket_id)
                    WHERE status IN ('pending','approved','processing') AND deleted_at IS NULL");
            }
            foreach ([
                'refund_requests_reference_number_unique' => 'reference_number',
                'idx_refund_requests_idempotency_key_unique' => 'idempotency_key',
            ] as $name => $col) {
                if (!$exists($name) && !$this->hasUniqueOn($physical, [$col])) {
                    DB::statement("CREATE UNIQUE INDEX {$name} ON {$physical} ({$col})");
                }
            }
            foreach ([
                'idx_refund_requests_user_status' => '(user_id, status)',
                'idx_refund_requests_event_status' => '(event_id, status)',
                'idx_refund_requests_status_created' => '(status, created_at)',
                'idx_refund_requests_ticket' => '(ticket_id)',
            ] as $name => $cols) {
                if (!$exists($name)) {
                    DB::statement("CREATE INDEX {$name} ON {$physical} {$cols}");
                }
            }
        }

        if ($logical === 'refund_policies') {
            if ($driver === 'mysql') {
                if (!Schema::hasColumn($physical, 'active_event_key')) {
                    DB::statement("ALTER TABLE {$physical} ADD COLUMN active_event_key VARCHAR(191)
                        GENERATED ALWAYS AS (CASE WHEN is_active = 1
                        THEN CAST(event_id AS CHAR(191)) ELSE NULL END) STORED");
                }
                if (!$exists('idx_refund_policies_active_event_unique')) {
                    DB::statement("CREATE UNIQUE INDEX idx_refund_policies_active_event_unique ON {$physical} (active_event_key)");
                }
            } elseif (!$exists('idx_refund_policies_active_event_unique')) {
                $active = $driver === 'pgsql' ? 'is_active = true' : 'is_active = 1';
                DB::statement("CREATE UNIQUE INDEX idx_refund_policies_active_event_unique
                    ON {$physical} (event_id) WHERE {$active} AND event_id IS NOT NULL");
            }
        }

        if ($logical === 'refund_appeals' && !$exists('idx_refund_appeals_request')) {
            DB::statement("CREATE INDEX idx_refund_appeals_request ON {$physical} (refund_request_id)");
        }
    }

    private function indexExists(string $table, string $name): bool
    {
        $driver = DB::getDriverName();
        if ($driver === 'sqlite') {
            return DB::table('sqlite_master')->where('type', 'index')
                ->where('tbl_name', $table)->where('name', $name)->exists();
        }
        if ($driver === 'pgsql') {
            return DB::table('pg_indexes')->where('tablename', $table)
                ->where('indexname', $name)->exists();
        }

        return DB::table('information_schema.statistics')
            ->whereRaw('table_schema = DATABASE()')->where('table_name', $table)
            ->where('index_name', $name)->exists();
    }

    private function hasUniqueOn(string $table, array $columns): bool
    {
        foreach ($this->uniqueIndexes($table) as $cols) {
            if ($cols === $columns) {
                return true;
            }
        }

        return false;
    }

    /** @return array<string, string[]> index name => columns (unique only) */
    private function uniqueIndexes(string $table): array
    {
        $driver = DB::getDriverName();
        $out = [];

        if ($driver === 'sqlite') {
            foreach (DB::select("PRAGMA index_list({$table})") as $idx) {
                if (!$idx->unique) {
                    continue;
                }
                $cols = array_map(fn ($c) => $c->name, DB::select("PRAGMA index_info({$idx->name})"));
                $out[$idx->name] = $cols;
            }
        } elseif ($driver === 'pgsql') {
            $rows = DB::select(
                "SELECT i.relname AS name, a.attname AS col, k.ord
                 FROM pg_index ix
                 JOIN pg_class i ON i.oid = ix.indexrelid
                 JOIN pg_class t ON t.oid = ix.indrelid
                 JOIN LATERAL unnest(ix.indkey) WITH ORDINALITY AS k(attnum, ord) ON true
                 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = k.attnum
                 WHERE t.relname = ? AND ix.indisunique AND NOT ix.indisprimary
                 ORDER BY i.relname, k.ord",
                [$table]
            );
            foreach ($rows as $r) {
                $out[$r->name][] = $r->col;
            }
        } elseif ($driver === 'mysql') {
            $rows = DB::table('information_schema.statistics')
                ->whereRaw('table_schema = DATABASE()')->where('table_name', $table)
                ->where('non_unique', 0)->where('index_name', '!=', 'PRIMARY')
                ->orderBy('index_name')->orderBy('seq_in_index')
                ->get(['index_name', 'column_name']);
            foreach ($rows as $r) {
                $out[$r->index_name][] = $r->column_name;
            }
        }

        return $out;
    }

    // ------------------------------------------------------------------
    // SQLite: rebuild each table with the target schema, preserving rows
    // ------------------------------------------------------------------

    private function rebuildSqlite(): void
    {
        DB::statement('PRAGMA foreign_keys = OFF');
        try {
            DB::transaction(function () {
                foreach (['refund_policies', 'refund_requests', 'refund_appeals'] as $table) {
                    $this->rebuildSqliteTable($table);
                }
                // payout_calculation_items.refund_request_id may be integer-typed;
                // values are UUID text (or remapped below) — fix orphans.
                if (Schema::hasTable('payout_calculation_items')
                    && Schema::hasColumn('payout_calculation_items', 'refund_request_id')) {
                    foreach (DB::table('payout_calculation_items')
                        ->whereNotNull('refund_request_id')->get(['id', 'refund_request_id']) as $row) {
                        $mapped = $this->idMaps['refund_requests'][(string) $row->refund_request_id] ?? null;
                        if ($mapped) {
                            DB::table('payout_calculation_items')->where('id', $row->id)
                                ->update(['refund_request_id' => $mapped]);
                        } elseif (!DB::table('refund_requests')->where('id', $row->refund_request_id)->exists()) {
                            DB::table('payout_calculation_items')->where('id', $row->id)
                                ->update(['refund_request_id' => null]);
                        }
                    }
                }
            });
        } finally {
            DB::statement('PRAGMA foreign_keys = ON');
        }
    }

    private function rebuildSqliteTable(string $table): void
    {
        $rows = DB::table($table)->get();
        $existing = Schema::getColumnListing($table);
        $target = $this->targetColumns($table);

        $this->createTargetTable($table, $table . '_new_refund');

        $map = [];
        $insert = [];
        foreach ($rows as $row) {
            $row = (array) $row;
            $oldId = (string) ($row['id'] ?? '');
            $newId = Str::isUuid($oldId) ? $oldId : (string) Str::uuid();
            $map[$oldId] = $newId;

            // Legacy backfills before column filtering.
            if ($table === 'refund_policies'
                && empty($row['refund_percentage_before_event'])
                && isset($row['refund_percentage'])) {
                $row['refund_percentage_before_event'] = $row['refund_percentage'];
            }
            if ($table === 'refund_appeals') {
                $row['appeal_reason'] = $row['appeal_reason'] ?? $row['reason'] ?? '';
                $row['review_notes'] = $row['review_notes'] ?? $row['admin_notes'] ?? null;
            }
            if ($table === 'refund_requests') {
                if (($row['refund_method'] ?? null) === 'original' || empty($row['refund_method'])) {
                    $row['refund_method'] = 'original_payment_method';
                }
                if (($row['status'] ?? null) === 'appealed') {
                    $row['status'] = 'pending';
                }
                if (!empty($row['refund_policy_id'])) {
                    $row['refund_policy_id'] = $this->idMaps['refund_policies'][(string) $row['refund_policy_id']]
                        ?? (Str::isUuid((string) $row['refund_policy_id']) ? $row['refund_policy_id'] : null);
                }
            }
            if ($table === 'refund_appeals' && !empty($row['refund_request_id'])) {
                $row['refund_request_id'] = $this->idMaps['refund_requests'][(string) $row['refund_request_id']]
                    ?? (Str::isUuid((string) $row['refund_request_id']) ? $row['refund_request_id'] : null);
                if ($row['refund_request_id'] === null) {
                    continue; // orphan appeal: parent request is gone
                }
            }

            $out = ['id' => $newId];
            foreach ($target as $name => [$kind, $nullable, $default]) {
                $value = $row[$name] ?? null;
                if ($value === null && !$nullable) {
                    $value = $default;
                }
                // Null FK values that point at missing rows so FKs can be added.
                if ($value !== null && str_starts_with($kind, 'ref:')) {
                    $ref = substr($kind, 4);
                    if (Schema::hasTable($ref)
                        && !DB::table($ref)->where('id', $value)->exists()) {
                        $value = null;
                    }
                }
                if ($name === 'refund_policy_id' && $value !== null
                    && !DB::table('refund_policies')->where('id', $value)->exists()) {
                    $value = null;
                }
                if ($name === 'refund_request_id' && $value !== null
                    && !DB::table('refund_requests')->where('id', $value)->exists()) {
                    continue 2; // orphan appeal
                }
                $out[$name] = is_bool($value) ? (int) $value : $value;
            }
            $out['created_at'] = $row['created_at'] ?? now();
            $out['updated_at'] = $row['updated_at'] ?? now();
            if (in_array($table, ['refund_requests', 'refund_appeals'], true)) {
                $out['deleted_at'] = $row['deleted_at'] ?? null;
            }
            $insert[] = $out;
        }
        $this->idMaps[$table] = $map;

        foreach (array_chunk($insert, 200) as $chunk) {
            DB::table($table . '_new_refund')->insert($chunk);
        }

        Schema::drop($table);
        Schema::rename($table . '_new_refund', $table);
        $this->createIndexes($table, $table);
    }

    // ------------------------------------------------------------------
    // PostgreSQL / MySQL: converge in place
    // ------------------------------------------------------------------

    private function fixInPlace(string $driver): void
    {
        $this->ensureColumns();
        $this->legacyBackfills();
        $this->dropRefundForeignKeys($driver);
        $this->dropBlanketUniques($driver);
        $this->convertPrimaryKeys($driver);
        $this->alignForeignKeyTypes($driver);
        $this->nullOrphans();
        $this->dropLegacyColumns();
        $this->applyDefaultsAndNullability($driver);
        $this->addForeignKeys($driver);
        foreach (['refund_policies', 'refund_requests', 'refund_appeals'] as $table) {
            $this->createIndexes($table, $table);
        }
        if ($driver === 'pgsql') {
            $this->addCheckConstraints();
        }
    }

    private function ensureColumns(): void
    {
        foreach (['refund_policies', 'refund_requests', 'refund_appeals'] as $table) {
            foreach ($this->targetColumns($table) as $name => [$kind, $nullable, $default]) {
                if (!Schema::hasColumn($table, $name)) {
                    Schema::table($table, function (Blueprint $t) use ($name, $kind, $nullable, $default) {
                        $this->addColumn($t, $name, $this->resolveKind($kind), true, $default);
                    });
                }
            }
            if (in_array($table, ['refund_requests', 'refund_appeals'], true)
                && !Schema::hasColumn($table, 'deleted_at')) {
                Schema::table($table, fn (Blueprint $t) => $t->softDeletes());
            }
            foreach (['created_at', 'updated_at'] as $ts) {
                if (!Schema::hasColumn($table, $ts)) {
                    Schema::table($table, fn (Blueprint $t) => $t->timestamp($ts)->nullable());
                }
            }
        }
    }

    private function legacyBackfills(): void
    {
        if (Schema::hasColumn('refund_policies', 'refund_percentage')) {
            DB::statement('UPDATE refund_policies
                SET refund_percentage_before_event = refund_percentage
                WHERE refund_percentage_before_event IS NULL');
        }
        if (Schema::hasColumn('refund_appeals', 'reason')) {
            DB::statement("UPDATE refund_appeals
                SET appeal_reason = reason
                WHERE appeal_reason IS NULL OR appeal_reason = ''");
        }
        if (Schema::hasColumn('refund_appeals', 'admin_notes')) {
            DB::statement('UPDATE refund_appeals
                SET review_notes = admin_notes WHERE review_notes IS NULL');
        }
        DB::table('refund_requests')->where('refund_method', 'original')
            ->orWhereNull('refund_method')
            ->update(['refund_method' => 'original_payment_method']);
        DB::table('refund_requests')->where('status', 'appealed')
            ->update(['status' => 'pending']);
        DB::table('refund_requests')->whereNull('currency')->update(['currency' => 'NGN']);
    }

    private function dropRefundForeignKeys(string $driver): void
    {
        if ($driver === 'pgsql') {
            $rows = DB::select(
                "SELECT conrelid::regclass::text AS tbl, conname
                 FROM pg_constraint
                 WHERE contype = 'f'
                   AND (conrelid::regclass::text LIKE 'refund%'
                        OR confrelid::regclass::text LIKE 'refund%')"
            );
            foreach ($rows as $r) {
                DB::statement("ALTER TABLE {$r->tbl} DROP CONSTRAINT IF EXISTS \"{$r->conname}\"");
            }
        } else {
            $rows = DB::table('information_schema.key_column_usage')
                ->whereRaw('table_schema = DATABASE()')
                ->whereNotNull('referenced_table_name')
                ->where(fn ($q) => $q->where('table_name', 'like', 'refund%')
                    ->orWhere('referenced_table_name', 'like', 'refund%'))
                ->get(['table_name', 'constraint_name']);
            foreach ($rows as $r) {
                try {
                    DB::statement("ALTER TABLE {$r->table_name} DROP FOREIGN KEY {$r->constraint_name}");
                } catch (\Throwable) {
                }
            }
        }
    }

    private function dropBlanketUniques(string $driver): void
    {
        $dropSets = [
            'refund_requests' => [['ticket_id']],
            'refund_policies' => [['organizer_id'], ['event_id']],
            'refund_appeals' => [['refund_request_id']],
        ];
        foreach ($dropSets as $table => $sets) {
            foreach ($this->uniqueIndexes($table) as $name => $cols) {
                $isActiveTicket = str_contains($name, 'active_ticket');
                if (in_array($cols, $sets, true) || $isActiveTicket) {
                    $this->dropIndex($driver, $table, $name);
                }
            }
        }
        // Duplicate unique on reference_number (idx_ + plain): keep one.
        $refUniques = array_filter(
            $this->uniqueIndexes('refund_requests'),
            fn ($cols) => $cols === ['reference_number']
        );
        if (count($refUniques) > 1) {
            $names = array_keys($refUniques);
            array_shift($names);
            foreach ($names as $name) {
                $this->dropIndex($driver, 'refund_requests', $name);
            }
        }
    }

    private function dropIndex(string $driver, string $table, string $name): void
    {
        try {
            if ($driver === 'mysql') {
                DB::statement("ALTER TABLE {$table} DROP INDEX {$name}");
            } else {
                // Unique indexes backing a UNIQUE constraint cannot be
                // dropped directly; drop the constraint first.
                DB::statement("ALTER TABLE {$table} DROP CONSTRAINT IF EXISTS \"{$name}\"");
                DB::statement("DROP INDEX IF EXISTS {$name}");
            }
        } catch (\Throwable) {
        }
    }

    private function convertPrimaryKeys(string $driver): void
    {
        // Referencing columns to remap when a PK changes type.
        $references = [
            'refund_policies' => [['refund_requests', 'refund_policy_id']],
            'refund_requests' => [
                ['refund_appeals', 'refund_request_id'],
                ['payout_calculation_items', 'refund_request_id'],
            ],
            'refund_appeals' => [],
        ];

        foreach (['refund_policies', 'refund_requests', 'refund_appeals'] as $table) {
            if ($this->columnKind($table, 'id') === 'uuid') {
                if ($driver === 'pgsql') {
                    DB::statement("ALTER TABLE {$table} ALTER COLUMN id SET DEFAULT gen_random_uuid()");
                }
                continue;
            }

            if (!Schema::hasColumn($table, 'id_uuid')) {
                Schema::table($table, fn (Blueprint $t) => $t->uuid('id_uuid')->nullable());
            }
            if ($driver === 'pgsql') {
                DB::statement("UPDATE {$table} SET id_uuid = gen_random_uuid() WHERE id_uuid IS NULL");
            } else {
                DB::statement("UPDATE {$table} SET id_uuid = UUID() WHERE id_uuid IS NULL");
            }

            foreach ($references[$table] as [$refTable, $refCol]) {
                if (!Schema::hasTable($refTable) || !Schema::hasColumn($refTable, $refCol)) {
                    continue;
                }
                if ($this->columnKind($refTable, $refCol) === 'uuid'
                    && !Schema::hasColumn($refTable, $refCol . '_uuid')) {
                    // Already UUID-typed but values are old bigint ids as text:
                    // they cannot match the new PKs; null them (orphan cleanup).
                    continue;
                }
                if (!Schema::hasColumn($refTable, $refCol . '_uuid')) {
                    Schema::table($refTable, fn (Blueprint $t) => $t->uuid($refCol . '_uuid')->nullable());
                }
                if ($driver === 'pgsql') {
                    DB::statement(
                        "UPDATE {$refTable} r SET {$refCol}_uuid = p.id_uuid
                         FROM {$table} p WHERE p.id::text = r.{$refCol}::text"
                    );
                } else {
                    DB::statement(
                        "UPDATE {$refTable} r JOIN {$table} p
                           ON CAST(p.id AS CHAR) = CAST(r.{$refCol} AS CHAR)
                         SET r.{$refCol}_uuid = p.id_uuid"
                    );
                }
                Schema::table($refTable, fn (Blueprint $t) => $t->dropColumn($refCol));
                Schema::table($refTable, fn (Blueprint $t) => $t->renameColumn($refCol . '_uuid', $refCol));
            }

            if ($driver === 'pgsql') {
                DB::statement("ALTER TABLE {$table} DROP CONSTRAINT IF EXISTS {$table}_pkey");
            } else {
                try {
                    DB::statement("ALTER TABLE {$table} DROP PRIMARY KEY");
                } catch (\Throwable) {
                }
            }
            Schema::table($table, fn (Blueprint $t) => $t->dropColumn('id'));
            Schema::table($table, fn (Blueprint $t) => $t->renameColumn('id_uuid', 'id'));
            if ($driver === 'pgsql') {
                DB::statement("ALTER TABLE {$table} ALTER COLUMN id SET NOT NULL");
                DB::statement("ALTER TABLE {$table} ALTER COLUMN id SET DEFAULT gen_random_uuid()");
                DB::statement("ALTER TABLE {$table} ADD PRIMARY KEY (id)");
            } else {
                DB::statement("ALTER TABLE {$table} MODIFY id CHAR(36) NOT NULL");
                DB::statement("ALTER TABLE {$table} ADD PRIMARY KEY (id)");
            }
        }
    }

    private function alignForeignKeyTypes(string $driver): void
    {
        foreach ($this->foreignKeys() as [$table, $col, $ref]) {
            if (!Schema::hasTable($ref) || !Schema::hasColumn($table, $col)) {
                continue;
            }
            $want = $ref === 'refund_policies' || $ref === 'refund_requests'
                ? 'uuid' : $this->pkKind($ref);
            $have = $this->columnKind($table, $col);
            if ($have === $want || ($want === 'string' && $have === 'uuid')) {
                continue;
            }

            if ($driver === 'pgsql') {
                $using = match ($want) {
                    'uuid' => "CASE WHEN {$col}::text ~ '^[0-9a-fA-F-]{36}$' THEN {$col}::text::uuid ELSE NULL END",
                    'bigint' => "CASE WHEN {$col}::text ~ '^[0-9]+$' THEN {$col}::text::bigint ELSE NULL END",
                    default => "{$col}::text",
                };
                $type = match ($want) {
                    'uuid' => 'uuid', 'bigint' => 'bigint', default => 'varchar(255)',
                };
                DB::statement("ALTER TABLE {$table} ALTER COLUMN {$col} DROP NOT NULL");
                DB::statement("ALTER TABLE {$table} ALTER COLUMN {$col} TYPE {$type} USING {$using}");
            } else {
                if ($want === 'uuid') {
                    DB::statement("UPDATE {$table} SET {$col} = NULL
                        WHERE {$col} IS NOT NULL AND CAST({$col} AS CHAR) NOT REGEXP '^[0-9a-fA-F-]{36}$'");
                    DB::statement("ALTER TABLE {$table} MODIFY {$col} CHAR(36) NULL");
                } elseif ($want === 'bigint') {
                    DB::statement("UPDATE {$table} SET {$col} = NULL
                        WHERE {$col} IS NOT NULL AND CAST({$col} AS CHAR) NOT REGEXP '^[0-9]+$'");
                    DB::statement("ALTER TABLE {$table} MODIFY {$col} BIGINT UNSIGNED NULL");
                } else {
                    DB::statement("ALTER TABLE {$table} MODIFY {$col} VARCHAR(255) NULL");
                }
            }
        }
    }

    private function nullOrphans(): void
    {
        foreach ($this->foreignKeys() as [$table, $col, $ref, $onDelete]) {
            if (!Schema::hasTable($ref) || !Schema::hasColumn($table, $col)) {
                continue;
            }
            if ($table === 'refund_appeals' && $col === 'refund_request_id') {
                DB::statement("DELETE FROM refund_appeals
                    WHERE refund_request_id IS NULL
                       OR refund_request_id NOT IN (SELECT id FROM refund_requests)");
                continue;
            }
            DB::statement("UPDATE {$table} SET {$col} = NULL
                WHERE {$col} IS NOT NULL AND {$col} NOT IN (SELECT id FROM {$ref})");
        }
        if (Schema::hasTable('payout_calculation_items')
            && Schema::hasColumn('payout_calculation_items', 'refund_request_id')) {
            try {
                DB::statement('UPDATE payout_calculation_items SET refund_request_id = NULL
                    WHERE refund_request_id IS NOT NULL
                      AND refund_request_id NOT IN (SELECT id FROM refund_requests)');
            } catch (\Throwable) {
                // Type mismatch on a driver we could not convert: leave values;
                // the FK is only re-added when types are compatible.
            }
        }
    }

    private function dropLegacyColumns(): void
    {
        foreach ([
            'refund_policies' => ['name', 'refund_percentage'],
            'refund_appeals' => ['reason', 'admin_notes'],
        ] as $table => $columns) {
            foreach ($columns as $column) {
                if (Schema::hasColumn($table, $column)) {
                    Schema::table($table, fn (Blueprint $t) => $t->dropColumn($column));
                }
            }
        }
    }

    private function applyDefaultsAndNullability(string $driver): void
    {
        foreach (['refund_policies', 'refund_requests', 'refund_appeals'] as $table) {
            foreach ($this->targetColumns($table) as $name => [$kind, $nullable, $default]) {
                if (!Schema::hasColumn($table, $name)) {
                    continue;
                }
                if (!$nullable && $default !== null) {
                    DB::table($table)->whereNull($name)->update([$name => $default]);
                }
                if ($driver === 'pgsql') {
                    if ($default !== null) {
                        $literal = is_bool($default)
                            ? ($default ? 'true' : 'false')
                            : (is_numeric($default) ? $default : "'" . str_replace("'", "''", $default) . "'");
                        DB::statement("ALTER TABLE {$table} ALTER COLUMN {$name} SET DEFAULT {$literal}");
                    }
                    DB::statement("ALTER TABLE {$table} ALTER COLUMN {$name} "
                        . ($nullable ? 'DROP NOT NULL' : 'SET NOT NULL'));
                } else {
                    $resolved = $this->resolveKind($kind);
                    Schema::table($table, function (Blueprint $t) use ($name, $resolved, $nullable, $default) {
                        $this->addColumnChange($t, $name, $resolved, $nullable, $default);
                    });
                }
            }
        }
    }

    private function addColumnChange(Blueprint $table, string $name, string $kind, bool $nullable, $default): void
    {
        $col = match ($kind) {
            'uuid' => $table->uuid($name),
            'bigint' => $table->unsignedBigInteger($name),
            'int' => $table->integer($name),
            'decimal' => $table->decimal($name, 12, 2),
            'bool' => $table->boolean($name),
            'json' => $table->json($name),
            'text' => $table->text($name),
            'timestamp' => $table->timestamp($name),
            default => $table->string($name),
        };
        $col->nullable($nullable);
        if ($default !== null) {
            $col->default($default);
        }
        $col->change();
    }

    private function addForeignKeys(string $driver): void
    {
        $fks = $this->foreignKeys();
        if (Schema::hasTable('payout_calculation_items')
            && Schema::hasColumn('payout_calculation_items', 'refund_request_id')
            && $this->columnKind('payout_calculation_items', 'refund_request_id') === 'uuid') {
            $fks[] = ['payout_calculation_items', 'refund_request_id', 'refund_requests', 'set null'];
        }

        foreach ($fks as [$table, $col, $ref, $onDelete]) {
            if (!Schema::hasTable($ref) || !Schema::hasColumn($table, $col)) {
                continue;
            }
            $name = "{$table}_{$col}_foreign";
            try {
                DB::statement("ALTER TABLE {$table} ADD CONSTRAINT {$name}
                    FOREIGN KEY ({$col}) REFERENCES {$ref}(id)
                    ON DELETE " . strtoupper($onDelete));
            } catch (\Throwable $e) {
                // Already exists (partial apply) is fine; anything else is real.
                if (!str_contains($e->getMessage(), 'already exists')
                    && !str_contains($e->getMessage(), 'Duplicate')) {
                    throw $e;
                }
            }
        }
    }

    private function addCheckConstraints(): void
    {
        $checks = [
            'chk_refund_requests_status' => "status IN ('pending','approved','rejected','processing','completed','failed')",
            'chk_refund_requests_reason' => "reason IN ('event_cancelled','personal_circumstances','duplicate_purchase','other','payment_issue','policy_violation')",
            'chk_refund_requests_refund_method' => "refund_method IN ('original_payment_method','store_credit','alternative_payment_method')",
        ];
        foreach ($checks as $name => $expr) {
            $exists = DB::table('pg_constraint')->where('conname', $name)->exists();
            if (!$exists) {
                DB::statement("ALTER TABLE refund_requests ADD CONSTRAINT {$name} CHECK ({$expr})");
            }
        }
        if (!DB::table('pg_constraint')->where('conname', 'chk_refund_appeals_status')->exists()) {
            DB::statement("ALTER TABLE refund_appeals ADD CONSTRAINT chk_refund_appeals_status
                CHECK (status IN ('pending','approved','rejected'))");
        }
    }

    // ------------------------------------------------------------------
    // Backfills shared by all drivers
    // ------------------------------------------------------------------

    private function backfillPolicyLinks(): void
    {
        // Link requests to their event's policy (active first, then latest).
        $unlinked = DB::table('refund_requests')
            ->whereNull('refund_policy_id')->whereNotNull('event_id')->get(['id', 'event_id']);
        foreach ($unlinked as $row) {
            $policyId = DB::table('refund_policies')->where('event_id', $row->event_id)
                ->orderByDesc('is_active')->orderByDesc('created_at')->value('id');
            if ($policyId) {
                DB::table('refund_requests')->where('id', $row->id)
                    ->update(['refund_policy_id' => $policyId]);
            }
        }

        // Snapshot policy terms + policy_version_id for linked requests.
        $linked = DB::table('refund_requests')->whereNotNull('refund_policy_id')
            ->where(fn ($q) => $q->whereNull('policy_snapshot')->orWhereNull('policy_version_id'))
            ->get(['id', 'refund_policy_id', 'policy_snapshot', 'policy_version_id']);
        foreach ($linked as $row) {
            $policy = DB::table('refund_policies')->where('id', $row->refund_policy_id)->first();
            if (!$policy) {
                continue;
            }
            $updates = ['policy_version_id' => (string) $policy->id];
            if (empty($row->policy_snapshot)) {
                $updates['policy_snapshot'] = json_encode([
                    'refund_policy_id' => $policy->id,
                    'refund_window_days' => $policy->refund_window_days,
                    'refund_percentage_before_event' => $policy->refund_percentage_before_event,
                    'refund_percentage_after_event_start' => $policy->refund_percentage_after_event_start,
                    'allow_refunds_after_event_start' => (bool) $policy->allow_refunds_after_event_start,
                    'processing_time_business_days' => $policy->processing_time_business_days,
                    'allowed_refund_methods' => json_decode($policy->allowed_refund_methods ?? 'null', true),
                    'refund_reasons' => json_decode($policy->refund_reasons ?? 'null', true),
                    'max_refunds_per_user' => $policy->max_refunds_per_user,
                    'captured_at' => now()->toIso8601String(),
                    'backfilled' => true,
                ]);
            }
            DB::table('refund_requests')->where('id', $row->id)->update($updates);
        }

        // Currency from the order where available.
        if (Schema::hasTable('orders')) {
            $rows = DB::table('refund_requests')->whereNotNull('order_id')
                ->get(['id', 'order_id', 'currency']);
            foreach ($rows as $row) {
                $currency = DB::table('orders')->where('id', $row->order_id)->value('currency');
                if ($currency && $currency !== $row->currency) {
                    DB::table('refund_requests')->where('id', $row->id)
                        ->update(['currency' => $currency]);
                }
            }
        }
    }
};

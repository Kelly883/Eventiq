<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;

return new class extends Migration
{
    // Disable the implicit transaction wrapper for this migration.
    // On managed PostgreSQL (Render, RDS, etc.), a prior statement failure
    // in the same transaction aborts the entire transaction, causing
    // subsequent CREATE TABLE/ALTER TABLE to fail with "current transaction is aborted".
    // By opting out, each statement runs in its own autocommit transaction.
    public $withinTransaction = false;

    /**
     * Security audit 2026-12-30 finding #77: the rebuild captured old
     * rows, dropped the table, recreated it with NOT NULL
     * event_id/ticket_tier_id/organizer_id/quantity_before/after/delta
     * and then reinserted $row->event_id etc. — columns the old schema
     * (2026_07_05_220100: ticket_inventory_id/user_id/quantity_change)
     * does not have. With any pre-existing rows the insert failed after
     * the drop (withinTransaction=false), losing the adjustment history.
     *
     * Now every old row is mapped BEFORE anything is touched
     * (event/tier/window via ticket_inventory, organizer via user_id,
     * delta from quantity_change, quantity_after from the inventory
     * row's current total_allocated, quantity_before = after - delta,
     * notes folded into reason). If any row cannot be mapped the
     * migration aborts with the original table untouched. The old
     * table is renamed aside, copied, count-verified, and only then
     * dropped, so a mid-copy failure preserves the history.
     */
    public function up(): void
    {
        $legacy = 'inventory_adjustments_legacy_20260721';

        if (Schema::hasTable('inventory_adjustments') && Schema::hasTable($legacy)) {
            throw new RuntimeException(
                'inventory_adjustments rebuild refused: both inventory_adjustments and '
                .$legacy.' exist (a previous run failed mid-copy). '
                .'Reconcile manually; no table was dropped.'
            );
        }

        if (! Schema::hasTable('inventory_adjustments') && ! Schema::hasTable($legacy)) {
            $this->createNewTable();

            return;
        }

        if (Schema::hasTable('inventory_adjustments')) {
            // Already the new schema: nothing to rebuild.
            if (Schema::hasColumn('inventory_adjustments', 'quantity_delta')) {
                return;
            }

            // Map + validate every row before touching the table.
            $mapped = $this->mapLegacyRows('inventory_adjustments');

            Schema::rename('inventory_adjustments', $legacy);
            $this->dropLegacyIndexes($legacy);
            $this->createNewTable();
            $this->insertMapped($mapped, count($mapped));
            Schema::dropIfExists($legacy);

            return;
        }

        // Resume after a failed run: legacy holds the history, the new
        // table was never (fully) created.
        $mapped = $this->mapLegacyRows($legacy);
        $this->dropLegacyIndexes($legacy);
        $this->createNewTable();
        $this->insertMapped($mapped, count($mapped));
        Schema::dropIfExists($legacy);
    }

    public function down(): void
    {
        $legacy = 'inventory_adjustments_legacy_20260721';

        if (! Schema::hasTable('inventory_adjustments')) {
            return;
        }
        if (Schema::hasTable($legacy)) {
            throw new RuntimeException(
                'inventory_adjustments rollback refused: '.$legacy.' already exists. '
                .'Reconcile manually; no table was dropped.'
            );
        }
        if (! Schema::hasColumn('inventory_adjustments', 'quantity_delta')) {
            return; // already the old schema
        }

        $expected = DB::table('inventory_adjustments')->count();
        Schema::rename('inventory_adjustments', $legacy);
        $this->dropLegacyIndexes($legacy);

        Schema::create('inventory_adjustments', function (Blueprint $table) {
            $table->id();
            $table->uuid('ticket_inventory_id')->nullable();
            $table->foreign('ticket_inventory_id')->references('id')->on('ticket_inventory')->onDelete('cascade');
            $table->uuid('user_id');
            $table->foreign('user_id')->references('id')->on('users')->cascadeOnDelete();
            $table->string('adjustment_type', 50);
            $table->integer('quantity_change');
            $table->string('reason');
            $table->text('notes')->nullable();
            $table->timestamps();
        });

        DB::table($legacy)->orderBy('created_at')->chunk(500, function ($rows) {
            $batch = [];
            foreach ($rows as $row) {
                $batch[] = [
                    'ticket_inventory_id' => $row->ticket_inventory_id ?? null,
                    'user_id' => $row->organizer_id,
                    'adjustment_type' => $row->adjustment_type,
                    'quantity_change' => $row->quantity_delta,
                    'reason' => $row->reason ?? '',
                    'notes' => null,
                    'created_at' => $row->created_at ?? null,
                    'updated_at' => $row->created_at ?? null,
                ];
            }
            if ($batch !== []) {
                DB::table('inventory_adjustments')->insert($batch);
            }
        });

        $copied = DB::table('inventory_adjustments')->count();
        if ($copied !== $expected) {
            throw new RuntimeException(
                "inventory_adjustments rollback refused: copied {$copied} of {$expected} rows. "
                .'The history is preserved in '.$legacy.'; no table was dropped.'
            );
        }

        Schema::dropIfExists($legacy);
    }

    /**
     * Map old-schema rows to the new schema, aborting (before any DDL)
     * if a row's inventory or organizer reference cannot be resolved.
     *
     * @return array<int, array<string, mixed>>
     */
    private function mapLegacyRows(string $table): array
    {
        $rows = DB::table($table)->orderBy('id')->get();
        if ($rows->isEmpty()) {
            return [];
        }

        $inventoryIds = $rows->pluck('ticket_inventory_id')->filter()->unique()->all();
        $inventory = $inventoryIds === []
            ? collect()
            : DB::table('ticket_inventory')->whereIn('id', $inventoryIds)->get()->keyBy(
                fn ($row) => (string) $row->id
            );
        $userIds = $rows->pluck('user_id')->filter()->unique()->all();
        $users = $userIds === []
            ? []
            : DB::table('users')->whereIn('id', $userIds)->pluck('id')
                ->map(fn ($id) => (string) $id)->flip()->all();

        $mapped = [];
        $truncatedNotes = 0;
        foreach ($rows as $row) {
            $inv = $inventory->get((string) ($row->ticket_inventory_id ?? ''));
            if ($inv === null || empty($inv->event_id) || empty($inv->ticket_tier_id)) {
                throw new RuntimeException(
                    'inventory_adjustments rebuild refused: adjustment '
                    .($row->id ?? '?').' references missing ticket_inventory '
                    .($row->ticket_inventory_id ?? 'null')
                    .'; event/tier cannot be derived. Original table untouched.'
                );
            }
            if (empty($row->user_id) || ! isset($users[(string) $row->user_id])) {
                throw new RuntimeException(
                    'inventory_adjustments rebuild refused: adjustment '
                    .($row->id ?? '?').' references missing organizer user '
                    .($row->user_id ?? 'null').'. Original table untouched.'
                );
            }

            $delta = (int) ($row->quantity_change ?? 0);
            $after = (int) ($inv->total_allocated ?? 0);

            $reason = (string) ($row->reason ?? '');
            $notes = trim((string) ($row->notes ?? ''));
            if ($notes !== '') {
                $reason = $reason === '' ? $notes : $reason.' — '.$notes;
            }
            if (mb_strlen($reason) > 500) {
                $reason = mb_substr($reason, 0, 497).'...';
                $truncatedNotes++;
            }

            $mapped[] = [
                'id' => (string) Str::uuid(),
                'event_id' => $inv->event_id,
                'ticket_tier_id' => $inv->ticket_tier_id,
                'pricing_window_id' => $inv->pricing_window_id ?? null,
                'organizer_id' => $row->user_id,
                'ticket_inventory_id' => $row->ticket_inventory_id,
                'adjustment_type' => $row->adjustment_type,
                'quantity_before' => $after - $delta,
                'quantity_after' => $after,
                'quantity_delta' => $delta,
                'reason' => $reason === '' ? null : $reason,
                'created_at' => $row->created_at ?? null,
            ];
        }

        if ($truncatedNotes > 0) {
            Log::warning(
                "inventory_adjustments rebuild: {$truncatedNotes} reason/notes values "
                .'truncated to the new 500-char reason column.'
            );
        }

        return $mapped;
    }

    private function insertMapped(array $mapped, int $expected): void
    {
        foreach (array_chunk($mapped, 500) as $batch) {
            DB::table('inventory_adjustments')->insert($batch);
        }

        $copied = DB::table('inventory_adjustments')->count();
        if ($copied !== $expected) {
            throw new RuntimeException(
                "inventory_adjustments rebuild refused: copied {$copied} of {$expected} rows. "
                .'The original history is preserved in the legacy table; it was not dropped.'
            );
        }
    }


    /**
     * Renaming a table keeps its index names, which would collide
     * with the same-named indexes on the rebuilt table. The legacy
     * table is only a copy source, so its indexes can go.
     */
    private function dropLegacyIndexes(string $table): void
    {
        foreach (Schema::getIndexes($table) as $index) {
            $name = $index['name'] ?? null;
            if (! $name || ($index['primary'] ?? false)) {
                continue;
            }
            if (DB::getDriverName() === 'mysql') {
                DB::statement("DROP INDEX `{$name}` ON `{$table}`");
            } else {
                DB::statement('DROP INDEX IF EXISTS "'.str_replace('"', '""', $name).'"');
            }
        }
    }

    private function createNewTable(): void
    {
        $isPostgres = Schema::getConnection()->getDriverName() === 'pgsql';
        Schema::create('inventory_adjustments', function (Blueprint $table) use ($isPostgres) {
            if ($isPostgres) {
                $table->uuid('id')->default(DB::raw('gen_random_uuid()'))->primary();
            } else {
                $table->uuid('id')->primary();
            }
            $table->foreignId('event_id')->constrained()->onDelete('cascade');
            $table->foreignId('ticket_tier_id')->constrained()->onDelete('cascade');
            $table->foreignUuid('pricing_window_id')->nullable()->constrained('pricing_windows')->onDelete('set null');
            $table->uuid('organizer_id')->constrained('users')->onDelete('cascade');
            $table->foreignUuid('ticket_inventory_id')->nullable()->constrained('ticket_inventory')->onDelete('cascade');
            $table->string('adjustment_type', 50);
            $table->integer('quantity_before');
            $table->integer('quantity_after');
            $table->integer('quantity_delta');
            $table->string('reason', 500)->nullable();
            $table->timestamp('created_at')->nullable();

            $table->index(['event_id', 'created_at'], 'idx_inventory_adjustments_event_created');
            $table->index('organizer_id');
        });
    }
};

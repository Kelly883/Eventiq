<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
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
     * Security audit 2026-12-30 finding #76: this migration used to
     * dropIfExists('audit_logs') and recreate it empty, irreversibly
     * destroying any audit history written under the 2026_07_04 schema.
     * It now renames the old table aside, copies every row into the new
     * schema (user_id -> adminId when adminId is unset, reason folded
     * into changes as legacy_reason), verifies the row count, and only
     * then drops the legacy table. If the copy fails, the legacy table
     * is left in place with the history intact and the migration fails
     * loudly instead of silently losing the trail.
     */
    public function up(): void
    {
        $legacy = 'audit_logs_legacy_step57';

        if (Schema::hasTable('audit_logs') && Schema::hasTable($legacy)) {
            throw new RuntimeException(
                'Step 57 audit_logs rebuild refused: both audit_logs and '
                .$legacy.' exist (a previous run failed mid-copy). '
                .'Reconcile manually; no table was dropped.'
            );
        }

        if (! Schema::hasTable('audit_logs') && ! Schema::hasTable($legacy)) {
            $this->createNewTable();

            return;
        }

        if (Schema::hasTable('audit_logs')) {
            // Already the step-57 schema (no legacy user_id column):
            // nothing to rebuild.
            if (! Schema::hasColumn('audit_logs', 'user_id')) {
                return;
            }
            Schema::rename('audit_logs', $legacy);
        }
        $this->dropLegacyIndexes($legacy);

        $expected = DB::table($legacy)->count();

        $this->createNewTable();

        $hasAdminId = Schema::hasColumn($legacy, 'adminId');
        $hasTargetUserId = Schema::hasColumn($legacy, 'targetUserId');
        $hasReason = Schema::hasColumn($legacy, 'reason');
        $hasUserId = Schema::hasColumn($legacy, 'user_id');

        DB::table($legacy)->orderBy('id')->chunk(500, function ($rows) use (
            $hasAdminId, $hasTargetUserId, $hasReason, $hasUserId
        ) {
            // Foreign keys to users: null out references to users that
            // no longer exist rather than failing the whole copy.
            $candidateIds = [];
            foreach ($rows as $row) {
                foreach (['adminId', 'targetUserId', 'user_id'] as $col) {
                    if (! empty($row->{$col})) {
                        $candidateIds[] = $row->{$col};
                    }
                }
            }
            $existingUsers = $candidateIds === []
                ? []
                : DB::table('users')->whereIn('id', array_unique($candidateIds))->pluck('id')
                    ->map(fn ($id) => (string) $id)->flip()->all();

            $batch = [];
            foreach ($rows as $row) {
                $adminId = $hasAdminId ? ($row->adminId ?? null) : null;
                if (empty($adminId) && $hasUserId) {
                    $adminId = $row->user_id ?? null;
                }
                $targetUserId = $hasTargetUserId ? ($row->targetUserId ?? null) : null;

                $changes = $row->changes ?? null;
                $reason = $hasReason ? ($row->reason ?? null) : null;
                if ($reason !== null && $reason !== '') {
                    $decoded = is_string($changes) ? json_decode($changes, true) : $changes;
                    $changes = json_encode([
                        'legacy_reason' => $reason,
                        'legacy_changes' => $decoded ?? $changes,
                    ]);
                }

                $batch[] = [
                    'id' => (string) Str::uuid(),
                    'adminId' => $adminId && isset($existingUsers[(string) $adminId]) ? $adminId : null,
                    'targetUserId' => $targetUserId && isset($existingUsers[(string) $targetUserId]) ? $targetUserId : null,
                    'action' => $row->action,
                    'entity' => $row->entity ?? null,
                    'entity_id' => $row->entity_id ?? null,
                    'changes' => $changes,
                    'request_id' => $row->request_id ?? null,
                    'oldValue' => null,
                    'newValue' => null,
                    'created_at' => $row->created_at ?? null,
                    'updated_at' => $row->updated_at ?? null,
                ];
            }
            if ($batch !== []) {
                DB::table('audit_logs')->insert($batch);
            }
        });

        $copied = DB::table('audit_logs')->count();
        if ($copied !== $expected) {
            throw new RuntimeException(
                "Step 57 audit_logs rebuild refused: copied {$copied} of {$expected} rows. "
                .'The original history is preserved in '.$legacy.'; no table was dropped.'
            );
        }

        Schema::dropIfExists($legacy);
    }

    public function down(): void
    {
        $legacy = 'audit_logs_legacy_step57';

        if (! Schema::hasTable('audit_logs')) {
            $this->createOldTable();

            return;
        }
        if (Schema::hasTable($legacy)) {
            throw new RuntimeException(
                'Step 57 audit_logs rollback refused: '.$legacy.' already exists. '
                .'Reconcile manually; no table was dropped.'
            );
        }
        if (Schema::hasColumn('audit_logs', 'user_id')) {
            return; // already the old schema
        }

        $expected = DB::table('audit_logs')->count();
        Schema::rename('audit_logs', $legacy);
        $this->dropLegacyIndexes($legacy);
        $this->createOldTable();

        DB::table($legacy)->orderBy('created_at')->chunk(500, function ($rows) {
            $candidateIds = [];
            foreach ($rows as $row) {
                if (! empty($row->adminId)) {
                    $candidateIds[] = $row->adminId;
                }
            }
            $existingUsers = $candidateIds === []
                ? []
                : DB::table('users')->whereIn('id', array_unique($candidateIds))->pluck('id')
                    ->map(fn ($id) => (string) $id)->flip()->all();

            $batch = [];
            foreach ($rows as $row) {
                $changes = $row->changes ?? null;
                $decoded = is_string($changes) ? json_decode($changes, true) : null;
                if (is_array($decoded) && array_key_exists('legacy_reason', $decoded)) {
                    $inner = $decoded['legacy_changes'] ?? null;
                    $changes = is_string($inner) || $inner === null ? $inner : json_encode($inner);
                }
                $batch[] = [
                    'action' => $row->action,
                    'entity' => $row->entity ?? '',
                    'entity_id' => $row->entity_id ?? null,
                    'changes' => $changes,
                    'user_id' => ! empty($row->adminId) && isset($existingUsers[(string) $row->adminId])
                        ? $row->adminId : null,
                    'request_id' => $row->request_id ?? null,
                    'created_at' => $row->created_at ?? null,
                    'updated_at' => $row->updated_at ?? null,
                ];
            }
            if ($batch !== []) {
                DB::table('audit_logs')->insert($batch);
            }
        });

        $copied = DB::table('audit_logs')->count();
        if ($copied !== $expected) {
            throw new RuntimeException(
                "Step 57 audit_logs rollback refused: copied {$copied} of {$expected} rows. "
                .'The history is preserved in '.$legacy.'; no table was dropped.'
            );
        }

        Schema::dropIfExists($legacy);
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
        Schema::create('audit_logs', function (Blueprint $table) use ($isPostgres) {
            if ($isPostgres) {
                $table->uuid('id')->default(DB::raw('gen_random_uuid()'))->primary();
            } else {
                $table->uuid('id')->primary();
            }
            $table->uuid('adminId')->nullable();
            $table->uuid('targetUserId')->nullable();
            $table->string('action');
            $table->string('entity')->nullable();
            $table->unsignedBigInteger('entity_id')->nullable();
            $table->json('changes')->nullable();
            $table->string('request_id')->nullable()->index();
            $table->json('oldValue')->nullable();
            $table->json('newValue')->nullable();
            $table->timestamps();

            $table->index(['targetUserId', 'created_at']);

            $table->foreign('adminId')->references('id')->on('users')->nullOnDelete();
            $table->foreign('targetUserId')->references('id')->on('users')->nullOnDelete();
        });
    }

    private function createOldTable(): void
    {
        Schema::create('audit_logs', function (Blueprint $table) {
            $table->id();
            $table->string('action');
            $table->string('entity');
            $table->unsignedBigInteger('entity_id')->nullable();
            $table->json('changes')->nullable();
            $table->uuid('user_id')->nullable();
            $table->foreign('user_id')->references('id')->on('users')->nullOnDelete();
            $table->string('request_id')->nullable()->index();
            $table->timestamps();
        });
    }
};

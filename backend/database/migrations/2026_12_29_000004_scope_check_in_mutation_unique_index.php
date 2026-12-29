<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public $withinTransaction = false;

    /**
     * Check-in idempotency is scoped to (actor, event, ticket): the
     * same client_mutation_id reused by another actor / for another
     * ticket is a different operation, not a replay. The old global
     * unique index on client_mutation_id alone made cross-scope
     * reuse collide (and the lookups returned another tenant's
     * check-in as a false success). Replace it with the composite.
     * Fully guarded for partial/drifted schemas (e.g. SQLite rebuilds
     * without check_ins.event_id).
     */
    public function up(): void
    {
        if (! Schema::hasTable('check_ins')
            || ! Schema::hasColumn('check_ins', 'client_mutation_id')) {
            return;
        }

        foreach (Schema::getIndexes('check_ins') as $index) {
            $columns = array_map('strtolower', $index['columns'] ?? []);
            if (($index['unique'] ?? false) && $columns === ['client_mutation_id']) {
                Schema::table('check_ins', function (Blueprint $table) use ($index) {
                    $table->dropUnique($index['name']);
                });
            }
        }

        $scope = array_values(array_filter(
            ['scanned_by', 'event_id', 'ticket_id', 'client_mutation_id'],
            fn (string $column) => Schema::hasColumn('check_ins', $column)
        ));
        if (count($scope) < 2) {
            return;
        }
        $exists = collect(Schema::getIndexes('check_ins'))->contains(
            fn (array $index) => ($index['unique'] ?? false)
                && array_map('strtolower', $index['columns'] ?? []) === $scope
        );
        if (! $exists) {
            Schema::table('check_ins', function (Blueprint $table) use ($scope) {
                $table->unique($scope, 'check_ins_mutation_scope_unique');
            });
        }
    }

    public function down(): void
    {
        if (! Schema::hasTable('check_ins')) {
            return;
        }
        foreach (Schema::getIndexes('check_ins') as $index) {
            if (($index['name'] ?? null) === 'check_ins_mutation_scope_unique') {
                Schema::table('check_ins', function (Blueprint $table) {
                    $table->dropUnique('check_ins_mutation_scope_unique');
                });
            }
        }
    }
};

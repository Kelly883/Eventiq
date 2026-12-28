<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Corrective: create-event 500 in production (2026-12-28 05:50 EST log)
 * at EventObserver::created -> AnalyticsEventsMetric::firstOrCreate
 * inside EventController::store's transaction. Same production schema
 * divergence class as the missing organizer role / compliance tables:
 * ensure the observer's bookkeeping tables and columns exist, add the
 * unique event_id index insertOrIgnore relies on (deduping first), and
 * resync bigint sequences. Guarded + autocommit (Neon pooler /
 * resumable), additive only, never drops history.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    public function up(): void
    {
        if (! Schema::hasTable('analytics_events_metrics')) {
            Schema::create('analytics_events_metrics', function (Blueprint $table) {
                $table->uuid('id')->primary();
                $table->unsignedBigInteger('event_id')->nullable()->index();
                $table->unsignedBigInteger('organizer_id')->nullable()->index();
                $table->decimal('total_revenue', 12, 2)->default(0);
                $table->integer('total_tickets_sold')->default(0);
                $table->integer('total_page_views')->default(0);
                $table->integer('total_ticket_page_views')->default(0);
                $table->decimal('conversion_rate', 5, 2)->default(0);
                $table->decimal('average_ticket_price', 10, 2)->default(0);
                $table->integer('peak_sales_hour')->nullable();
                $table->unsignedBigInteger('top_ticket_tier_id')->nullable();
                $table->timestamp('last_updated_at')->nullable();
                $table->timestamps();
            });
        } else {
            $columns = [
                'event_id' => fn (Blueprint $t) => $t->unsignedBigInteger('event_id')->nullable(),
                'organizer_id' => fn (Blueprint $t) => $t->unsignedBigInteger('organizer_id')->nullable(),
                'total_revenue' => fn (Blueprint $t) => $t->decimal('total_revenue', 12, 2)->default(0),
                'total_tickets_sold' => fn (Blueprint $t) => $t->integer('total_tickets_sold')->default(0),
                'total_page_views' => fn (Blueprint $t) => $t->integer('total_page_views')->default(0),
                'total_ticket_page_views' => fn (Blueprint $t) => $t->integer('total_ticket_page_views')->default(0),
                'conversion_rate' => fn (Blueprint $t) => $t->decimal('conversion_rate', 5, 2)->default(0),
                'average_ticket_price' => fn (Blueprint $t) => $t->decimal('average_ticket_price', 10, 2)->default(0),
                'peak_sales_hour' => fn (Blueprint $t) => $t->integer('peak_sales_hour')->nullable(),
                'top_ticket_tier_id' => fn (Blueprint $t) => $t->unsignedBigInteger('top_ticket_tier_id')->nullable(),
                'last_updated_at' => fn (Blueprint $t) => $t->timestamp('last_updated_at')->nullable(),
                'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
                'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
            ];
            foreach ($columns as $name => $definition) {
                if (! Schema::hasColumn('analytics_events_metrics', $name)) {
                    Schema::table('analytics_events_metrics', $definition);
                }
            }
        }

        // Unique event_id so insertOrIgnore is truly conflict-safe.
        // Dedupe first (keep earliest row per event), then add index
        // only if no unique index on event_id exists yet.
        if (Schema::hasColumn('analytics_events_metrics', 'event_id')
            && ! $this->hasUniqueIndexOn('analytics_events_metrics', 'event_id')) {
            DB::statement(
                'DELETE FROM analytics_events_metrics WHERE id IN ('
                . 'SELECT id FROM (SELECT id, ROW_NUMBER() OVER '
                . '(PARTITION BY event_id ORDER BY created_at, id) AS rn '
                . 'FROM analytics_events_metrics WHERE event_id IS NOT NULL) ranked WHERE rn > 1)'
            );
            Schema::table('analytics_events_metrics', function (Blueprint $table) {
                $table->unique('event_id', 'analytics_events_metrics_event_id_unique');
            });
        }

        if (! Schema::hasTable('events_calendar_summary')) {
            Schema::create('events_calendar_summary', function (Blueprint $table) {
                $table->id();
                $table->date('event_date')->unique('idx_summary_event_date');
                $table->unsignedInteger('total_events')->default(0);
                $table->unsignedInteger('total_capacity')->default(0);
                $table->unsignedInteger('published_events')->default(0);
                $table->unsignedInteger('published_capacity')->default(0);
                $table->unsignedInteger('draft_events')->default(0);
                $table->unsignedInteger('cancelled_events')->default(0);
                $table->timestamp('last_refreshed_at')->nullable();
                $table->timestamps();
            });
        }

        if (DB::getDriverName() === 'pgsql') {
            foreach (['events_calendar_summary', 'analytics_events_metrics'] as $table) {
                // Only bigint ids have sequences; uuid ids (fresh
                // analytics schema) must be skipped before MAX(id)
                // is even parsed.
                $type = DB::selectOne(
                    'SELECT data_type FROM information_schema.columns '
                    . 'WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?',
                    [$table, 'id']
                )?->data_type;
                if ($type === 'bigint') {
                    DB::statement(
                        "SELECT setval(seq, COALESCE((SELECT MAX(id) FROM {$table}), 0) + 1, false) "
                        . "FROM pg_get_serial_sequence('{$table}', 'id') AS seq WHERE seq IS NOT NULL"
                    );
                }
            }
        }
    }

    private function hasUniqueIndexOn(string $table, string $column): bool
    {
        foreach (Schema::getIndexes($table) as $index) {
            if (($index['unique'] ?? false) && ($index['columns'] ?? []) === [$column]) {
                return true;
            }
        }

        return false;
    }

    public function down(): void
    {
        // Corrective migration: never drop analytics history.
    }
};

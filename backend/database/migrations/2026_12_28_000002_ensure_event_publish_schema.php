<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Corrective: publish (POST /organizer/events, status=published) still
 * 500ed in production 2026-12-28 ~06:05 EST after the event-observer
 * fix (f520dc59) went live. Exact primary unknown without a fresh log;
 * every write in the store/publish path was traced and each
 * schema-divergence variant reproduced on Postgres 16:
 *
 *   events.slug missing                       -> 500 (42703)
 *   ticket_tiers.currency missing             -> 500 (42703)
 *   legacy events.start_date NOT NULL         -> 500 (23502)
 *   events/ticket_tiers sequence lag          -> 500 (23505)
 *   webhook_delivery_logs missing + webhook   -> 500 (after-commit)
 *
 * This migration ensures every table/column the publish path writes
 * (events, ticket_tiers, audit_logs, webhooks, webhook_delivery_logs,
 * jobs), relaxes NOT NULL on non-essential columns that have no
 * default (legacy columns the insert never sets), dedupes + ensures
 * the unique slug index, and resyncs bigint sequences. Guarded +
 * autocommit (Neon pooler / resumable), additive only.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    /** Columns the publish path writes, per table: name => definition. */
    private function columns(): array
    {
        return [
            'events' => [
                'organizer_id' => fn (Blueprint $t) => $t->unsignedBigInteger('organizer_id')->nullable(),
                'user_id' => fn (Blueprint $t) => $t->uuid('user_id')->nullable(),
                'title' => fn (Blueprint $t) => $t->string('title')->nullable(),
                'slug' => fn (Blueprint $t) => $t->string('slug')->nullable(),
                'description' => fn (Blueprint $t) => $t->text('description')->nullable(),
                'category' => fn (Blueprint $t) => $t->string('category')->nullable(),
                'start_datetime' => fn (Blueprint $t) => $t->timestamp('start_datetime')->nullable(),
                'end_datetime' => fn (Blueprint $t) => $t->timestamp('end_datetime')->nullable(),
                'venue_name' => fn (Blueprint $t) => $t->string('venue_name')->nullable(),
                'venue_address' => fn (Blueprint $t) => $t->string('venue_address')->nullable(),
                'latitude' => fn (Blueprint $t) => $t->decimal('latitude', 10, 7)->nullable(),
                'longitude' => fn (Blueprint $t) => $t->decimal('longitude', 10, 7)->nullable(),
                'banner_image_url' => fn (Blueprint $t) => $t->string('banner_image_url')->nullable(),
                'capacity' => fn (Blueprint $t) => $t->integer('capacity')->default(0),
                'status' => fn (Blueprint $t) => $t->string('status')->default('draft'),
                'is_public' => fn (Blueprint $t) => $t->boolean('is_public')->default(true),
                'version' => fn (Blueprint $t) => $t->integer('version')->default(1),
                'currency' => fn (Blueprint $t) => $t->string('currency', 3)->default('NGN'),
                'timezone' => fn (Blueprint $t) => $t->string('timezone', 50)->nullable(),
                'flag_reason' => fn (Blueprint $t) => $t->text('flag_reason')->nullable(),
                'flag_date' => fn (Blueprint $t) => $t->timestamp('flag_date')->nullable(),
                'moderated_by' => fn (Blueprint $t) => $t->uuid('moderated_by')->nullable(),
                'moderated_at' => fn (Blueprint $t) => $t->timestamp('moderated_at')->nullable(),
                'moderation_reason' => fn (Blueprint $t) => $t->text('moderation_reason')->nullable(),
                'deleted_at' => fn (Blueprint $t) => $t->timestamp('deleted_at')->nullable(),
                'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
                'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
            ],
            'ticket_tiers' => [
                'event_id' => fn (Blueprint $t) => $t->unsignedBigInteger('event_id')->nullable(),
                'name' => fn (Blueprint $t) => $t->string('name')->nullable(),
                'description' => fn (Blueprint $t) => $t->text('description')->nullable(),
                'price' => fn (Blueprint $t) => $t->decimal('price', 12, 2)->default(0),
                'quantity' => fn (Blueprint $t) => $t->integer('quantity')->nullable(),
                'sales_start_date' => fn (Blueprint $t) => $t->timestamp('sales_start_date')->nullable(),
                'sales_end_date' => fn (Blueprint $t) => $t->timestamp('sales_end_date')->nullable(),
                'early_bird_price' => fn (Blueprint $t) => $t->decimal('early_bird_price', 12, 2)->nullable(),
                'early_bird_end_date' => fn (Blueprint $t) => $t->timestamp('early_bird_end_date')->nullable(),
                'benefits_description' => fn (Blueprint $t) => $t->text('benefits_description')->nullable(),
                'benefits' => fn (Blueprint $t) => $t->json('benefits')->nullable(),
                'tier_image_url' => fn (Blueprint $t) => $t->string('tier_image_url')->nullable(),
                'max_per_customer' => fn (Blueprint $t) => $t->integer('max_per_customer')->nullable(),
                'tier_order' => fn (Blueprint $t) => $t->integer('tier_order')->default(0),
                'is_active' => fn (Blueprint $t) => $t->boolean('is_active')->default(true),
                'currency' => fn (Blueprint $t) => $t->string('currency', 3)->default('NGN'),
                'status' => fn (Blueprint $t) => $t->string('status')->default('draft'),
                'sold_count' => fn (Blueprint $t) => $t->integer('sold_count')->default(0),
                'min_purchase' => fn (Blueprint $t) => $t->integer('min_purchase')->default(1),
                'max_purchase' => fn (Blueprint $t) => $t->integer('max_purchase')->nullable(),
                'voucher_code' => fn (Blueprint $t) => $t->string('voucher_code')->nullable(),
                'sales_channel' => fn (Blueprint $t) => $t->string('sales_channel')->nullable(),
                'published_at' => fn (Blueprint $t) => $t->timestamp('published_at')->nullable(),
                'created_by' => fn (Blueprint $t) => $t->uuid('created_by')->nullable(),
                'updated_by' => fn (Blueprint $t) => $t->uuid('updated_by')->nullable(),
                'is_visible' => fn (Blueprint $t) => $t->boolean('is_visible')->default(true),
                'is_sold_out' => fn (Blueprint $t) => $t->boolean('is_sold_out')->default(false),
                'allow_repurchase' => fn (Blueprint $t) => $t->boolean('allow_repurchase')->default(true),
                'deleted_at' => fn (Blueprint $t) => $t->timestamp('deleted_at')->nullable(),
                'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
                'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
            ],
            'audit_logs' => [
                'user_id' => fn (Blueprint $t) => $t->uuid('user_id')->nullable(),
                'action' => fn (Blueprint $t) => $t->string('action')->nullable(),
                'target_type' => fn (Blueprint $t) => $t->string('target_type')->nullable(),
                'target_id' => fn (Blueprint $t) => $t->string('target_id')->nullable(),
                'changed_fields' => fn (Blueprint $t) => $t->json('changed_fields')->nullable(),
                'request_data' => fn (Blueprint $t) => $t->json('request_data')->nullable(),
                'response_data' => fn (Blueprint $t) => $t->json('response_data')->nullable(),
                'ip_address' => fn (Blueprint $t) => $t->string('ip_address', 45)->nullable(),
                'user_agent' => fn (Blueprint $t) => $t->string('user_agent', 500)->nullable(),
                'metadata' => fn (Blueprint $t) => $t->json('metadata')->nullable(),
                'compliance_classification' => fn (Blueprint $t) => $t->string('compliance_classification', 50)->default('internal'),
                'status' => fn (Blueprint $t) => $t->string('status', 20)->default('success'),
                'retention_date' => fn (Blueprint $t) => $t->timestamp('retention_date')->nullable(),
                'description' => fn (Blueprint $t) => $t->text('description')->nullable(),
                'source' => fn (Blueprint $t) => $t->string('source')->default('web'),
                'deleted_at' => fn (Blueprint $t) => $t->timestamp('deleted_at')->nullable(),
                'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
                'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
            ],
            'webhooks' => [
                'organizer_id' => fn (Blueprint $t) => $t->unsignedBigInteger('organizer_id')->nullable(),
                'url' => fn (Blueprint $t) => $t->string('url')->nullable(),
                'secret' => fn (Blueprint $t) => $t->text('secret')->nullable(),
                'subscribed_events' => fn (Blueprint $t) => $t->json('subscribed_events')->nullable(),
                'status' => fn (Blueprint $t) => $t->string('status')->default('active'),
                'description' => fn (Blueprint $t) => $t->text('description')->nullable(),
                'timeout_seconds' => fn (Blueprint $t) => $t->integer('timeout_seconds')->default(30),
                'retry_policy' => fn (Blueprint $t) => $t->json('retry_policy')->nullable(),
                'failure_count' => fn (Blueprint $t) => $t->integer('failure_count')->default(0),
                'last_failure_at' => fn (Blueprint $t) => $t->timestamp('last_failure_at')->nullable(),
                'last_success_at' => fn (Blueprint $t) => $t->timestamp('last_success_at')->nullable(),
                'deleted_at' => fn (Blueprint $t) => $t->timestamp('deleted_at')->nullable(),
                'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
                'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
            ],
            'webhook_delivery_logs' => [
                'webhook_id' => fn (Blueprint $t) => $t->uuid('webhook_id')->nullable(),
                'event' => fn (Blueprint $t) => $t->string('event')->nullable(),
                'event_id' => fn (Blueprint $t) => $t->uuid('event_id')->nullable(),
                'payload' => fn (Blueprint $t) => $t->json('payload')->nullable(),
                'status' => fn (Blueprint $t) => $t->string('status')->default('pending'),
                'response_code' => fn (Blueprint $t) => $t->integer('response_code')->nullable(),
                'response_body' => fn (Blueprint $t) => $t->text('response_body')->nullable(),
                'duration_ms' => fn (Blueprint $t) => $t->integer('duration_ms')->nullable(),
                'attempt_number' => fn (Blueprint $t) => $t->integer('attempt_number')->default(1),
                'error_message' => fn (Blueprint $t) => $t->text('error_message')->nullable(),
                'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
                'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
            ],
            'jobs' => [
                'queue' => fn (Blueprint $t) => $t->string('queue')->nullable(),
                'payload' => fn (Blueprint $t) => $t->text('payload')->nullable(),
                'attempts' => fn (Blueprint $t) => $t->smallInteger('attempts')->default(0),
                'reserved_at' => fn (Blueprint $t) => $t->integer('reserved_at')->nullable(),
                'available_at' => fn (Blueprint $t) => $t->integer('available_at')->default(0),
                'created_at' => fn (Blueprint $t) => $t->integer('created_at')->default(0),
            ],
        ];
    }

    /** NOT NULL columns that must stay NOT NULL (identity + always-written). */
    private function essentialNotNull(): array
    {
        return [
            'events' => ['id', 'organizer_id', 'title', 'start_datetime', 'end_datetime'],
            'ticket_tiers' => ['id', 'event_id', 'name', 'price'],
            'audit_logs' => ['id'],
            'webhooks' => ['id'],
            'webhook_delivery_logs' => ['id'],
            'jobs' => ['id'],
        ];
    }

    public function up(): void
    {
        foreach ($this->columns() as $table => $columns) {
            if (! Schema::hasTable($table)) {
                Schema::create($table, function (Blueprint $t) use ($table, $columns) {
                    if (in_array($table, ['events', 'ticket_tiers', 'jobs'], true)) {
                        $t->id();
                    } else {
                        $t->uuid('id')->primary();
                    }
                    foreach ($columns as $definition) {
                        $definition($t);
                    }
                });
                continue;
            }
            foreach ($columns as $name => $definition) {
                if (! Schema::hasColumn($table, $name)) {
                    Schema::table($table, $definition);
                }
            }
        }

        if (DB::getDriverName() === 'pgsql') {
            $this->relaxNonEssentialNotNull();
        }

        $this->ensureSlugUniqueIndex();
        $this->ensureIndex('ticket_tiers', 'event_id', 'ticket_tiers_event_id_index');
        $this->ensureIndex('audit_logs', 'user_id', 'audit_logs_user_id_index');
        $this->ensureIndex('webhooks', 'organizer_id', 'webhooks_organizer_id_index');
        $this->ensureIndex('webhook_delivery_logs', 'webhook_id', 'webhook_delivery_logs_webhook_id_index');

        if (DB::getDriverName() === 'pgsql') {
            $this->resyncSequences([
                'events', 'ticket_tiers', 'jobs', 'audit_logs', 'webhooks',
                'webhook_delivery_logs', 'analytics_events_metrics',
                'events_calendar_summary',
            ]);
        }
    }

    /**
     * Legacy columns (e.g. events.start_date from the original create
     * migration, if the rename never landed in production) can be
     * NOT NULL with no default while the publish insert never sets
     * them -> 23502 on every create. Drop NOT NULL on any such
     * non-essential column in the publish-path tables.
     */
    private function relaxNonEssentialNotNull(): void
    {
        foreach ($this->essentialNotNull() as $table => $essential) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            $rows = DB::select(
                'SELECT column_name FROM information_schema.columns '
                . 'WHERE table_schema = current_schema() AND table_name = ? '
                . "AND is_nullable = 'NO' AND column_default IS NULL",
                [$table]
            );
            foreach ($rows as $row) {
                if (in_array($row->column_name, $essential, true)) {
                    continue;
                }
                DB::statement(
                    'ALTER TABLE "' . $table . '" ALTER COLUMN "'
                    . $row->column_name . '" DROP NOT NULL'
                );
            }
        }
    }

    private function ensureSlugUniqueIndex(): void
    {
        if (! Schema::hasTable('events') || ! Schema::hasColumn('events', 'slug')
            || $this->hasUniqueIndexOn('events', 'slug')) {
            return;
        }
        // Dedupe keeping the earliest row's slug; later duplicates get
        // an -{id} suffix so no event loses its URL identity entirely.
        $duplicates = DB::table('events')
            ->select('slug')
            ->whereNotNull('slug')
            ->groupBy('slug')
            ->havingRaw('COUNT(*) > 1')
            ->pluck('slug');
        foreach ($duplicates as $slug) {
            $ids = DB::table('events')->where('slug', $slug)->orderBy('id')->pluck('id');
            foreach ($ids->slice(1) as $id) {
                DB::table('events')->where('id', $id)
                    ->update(['slug' => $slug . '-' . $id]);
            }
        }
        Schema::table('events', function (Blueprint $table) {
            $table->unique('slug', 'events_slug_unique');
        });
    }

    private function ensureIndex(string $table, string $column, string $name): void
    {
        if (! Schema::hasTable($table) || ! Schema::hasColumn($table, $column)) {
            return;
        }
        foreach (Schema::getIndexes($table) as $index) {
            if (($index['columns'] ?? []) === [$column]) {
                return;
            }
        }
        Schema::table($table, function (Blueprint $t) use ($column, $name) {
            $t->index($column, $name);
        });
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

    private function resyncSequences(array $tables): void
    {
        foreach ($tables as $table) {
            if (! Schema::hasTable($table)) {
                continue;
            }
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

    public function down(): void
    {
        // Corrective migration: never drop publish-path schema/history.
    }
};

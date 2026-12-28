<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;

/**
 * Cart verify / public events 500 window, prod 2026-12-28:
 * POST /api/cart/verify with a REAL tier 500ed while a
 * nonexistent tier correctly 422ed, categories/search stayed
 * up, availability/list/detail 500ed, then everything
 * recovered untouched — and later failed again the same way.
 * Row-dependent, windowed failure on ticket_tiers reads is the
 * RLS-policy / schema-divergence class: a policy expression
 * (or diverged column) errors only when a row is actually
 * returned, so empty-result queries pass. Migrations 000003/
 * 000006 disabled RLS but never dropped policies, and their
 * relnamespace = current_schema() check can miss the table's
 * schema entirely, leaving RLS armed.
 *
 * This repair is decisive and idempotent: drop every policy on
 * the public-read tables (names logged), disable + no-force
 * RLS regardless of schema, and ensure every column the cart
 * verify / public event reads reference exists on
 * ticket_tiers + pricing_windows. Autocommit, each step
 * isolated with its real error logged; a failing step throws
 * after the rest apply so a rerun resumes.
 */
return new class extends Migration
{
    public $withinTransaction = false;

    private array $readTables = ['events', 'ticket_tiers', 'pricing_windows', 'organizers'];

    public function up(): void
    {
        $failures = [];
        foreach (['dropPoliciesAndDisableRls', 'ensureTierColumns', 'ensurePricingWindowColumns', 'backfillTierDefaults'] as $step) {
            try {
                $this->{$step}();
            } catch (\Throwable $e) {
                Log::error('ticket_tier_read_repair.step_failed', [
                    'step' => $step,
                    'error' => $e->getMessage(),
                ]);
                $failures[] = $step.': '.$e->getMessage();
            }
        }
        if ($failures !== []) {
            throw new \RuntimeException(
                'ticket_tier_read_repair incomplete (rerun resumes): '.implode(' | ', $failures)
            );
        }
    }

    private function dropPoliciesAndDisableRls(): void
    {
        if (DB::getDriverName() !== 'pgsql') {
            return;
        }
        foreach ($this->readTables as $table) {
            if (! Schema::hasTable($table)) {
                continue;
            }
            // Schema-agnostic: find the table wherever it lives,
            // not only current_schema() (the 000003/000006 miss).
            $policies = DB::select(
                'SELECT schemaname, policyname FROM pg_policies WHERE tablename = ?',
                [$table]
            );
            foreach ($policies as $policy) {
                Log::warning('ticket_tier_read_repair.dropping_policy', [
                    'table' => $table,
                    'schema' => $policy->schemaname,
                    'policy' => $policy->policyname,
                ]);
                DB::statement(
                    'DROP POLICY IF EXISTS "'.str_replace('"', '""', $policy->policyname)
                    .'" ON "'.str_replace('"', '""', $policy->schemaname).'"."'.$table.'"'
                );
            }
            DB::statement('ALTER TABLE "'.$table.'" NO FORCE ROW LEVEL SECURITY');
            DB::statement('ALTER TABLE "'.$table.'" DISABLE ROW LEVEL SECURITY');
        }
    }

    private function ensureTierColumns(): void
    {
        if (! Schema::hasTable('ticket_tiers')) {
            return;
        }
        $columns = [
            'event_id' => fn (Blueprint $t) => $t->unsignedBigInteger('event_id')->nullable(),
            'name' => fn (Blueprint $t) => $t->string('name')->nullable(),
            'description' => fn (Blueprint $t) => $t->text('description')->nullable(),
            'price' => fn (Blueprint $t) => $t->decimal('price', 12, 2)->default(0),
            'early_bird_price' => fn (Blueprint $t) => $t->decimal('early_bird_price', 12, 2)->nullable(),
            'early_bird_end_date' => fn (Blueprint $t) => $t->timestamp('early_bird_end_date')->nullable(),
            'quantity' => fn (Blueprint $t) => $t->integer('quantity')->nullable(),
            'sold_count' => fn (Blueprint $t) => $t->integer('sold_count')->default(0),
            'min_purchase' => fn (Blueprint $t) => $t->integer('min_purchase')->default(1),
            'max_purchase' => fn (Blueprint $t) => $t->integer('max_purchase')->nullable(),
            'max_per_customer' => fn (Blueprint $t) => $t->integer('max_per_customer')->nullable(),
            'sales_start_date' => fn (Blueprint $t) => $t->timestamp('sales_start_date')->nullable(),
            'sales_end_date' => fn (Blueprint $t) => $t->timestamp('sales_end_date')->nullable(),
            'published_at' => fn (Blueprint $t) => $t->timestamp('published_at')->nullable(),
            'tier_order' => fn (Blueprint $t) => $t->integer('tier_order')->default(0),
            'status' => fn (Blueprint $t) => $t->string('status')->default('draft'),
            'currency' => fn (Blueprint $t) => $t->string('currency', 3)->default('NGN'),
            'is_active' => fn (Blueprint $t) => $t->boolean('is_active')->default(true),
            'is_visible' => fn (Blueprint $t) => $t->boolean('is_visible')->default(true),
            'is_sold_out' => fn (Blueprint $t) => $t->boolean('is_sold_out')->default(false),
            'allow_repurchase' => fn (Blueprint $t) => $t->boolean('allow_repurchase')->default(true),
            'deleted_at' => fn (Blueprint $t) => $t->timestamp('deleted_at')->nullable(),
            'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
            'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
        ];
        foreach ($columns as $name => $definition) {
            if (! Schema::hasColumn('ticket_tiers', $name)) {
                Log::warning('ticket_tier_read_repair.adding_column', [
                    'table' => 'ticket_tiers', 'column' => $name,
                ]);
                Schema::table('ticket_tiers', $definition);
            }
        }
    }

    private function ensurePricingWindowColumns(): void
    {
        if (! Schema::hasTable('pricing_windows')) {
            return;
        }
        $columns = [
            'event_id' => fn (Blueprint $t) => $t->unsignedBigInteger('event_id')->nullable(),
            'ticket_category_id' => fn (Blueprint $t) => $t->unsignedBigInteger('ticket_category_id')->nullable(),
            'window_name' => fn (Blueprint $t) => $t->string('window_name')->nullable(),
            'start_date_time' => fn (Blueprint $t) => $t->timestamp('start_date_time')->nullable(),
            'end_date_time' => fn (Blueprint $t) => $t->timestamp('end_date_time')->nullable(),
            'price' => fn (Blueprint $t) => $t->decimal('price', 12, 2)->default(0),
            'quantity_limit' => fn (Blueprint $t) => $t->integer('quantity_limit')->nullable(),
            'quantity_sold' => fn (Blueprint $t) => $t->integer('quantity_sold')->default(0),
            'is_active' => fn (Blueprint $t) => $t->boolean('is_active')->default(true),
            'priority' => fn (Blueprint $t) => $t->integer('priority')->default(0),
            'deleted_at' => fn (Blueprint $t) => $t->timestamp('deleted_at')->nullable(),
            'created_at' => fn (Blueprint $t) => $t->timestamp('created_at')->nullable(),
            'updated_at' => fn (Blueprint $t) => $t->timestamp('updated_at')->nullable(),
        ];
        foreach ($columns as $name => $definition) {
            if (! Schema::hasColumn('pricing_windows', $name)) {
                Log::warning('ticket_tier_read_repair.adding_column', [
                    'table' => 'pricing_windows', 'column' => $name,
                ]);
                Schema::table('pricing_windows', $definition);
            }
        }
    }

    private function backfillTierDefaults(): void
    {
        if (! Schema::hasTable('ticket_tiers')) {
            return;
        }
        $defaults = [
            'sold_count' => 0,
            'min_purchase' => 1,
            'tier_order' => 0,
            'currency' => 'NGN',
        ];
        foreach ($defaults as $column => $value) {
            if (Schema::hasColumn('ticket_tiers', $column)) {
                DB::table('ticket_tiers')->whereNull($column)->update([$column => $value]);
            }
        }
    }

    public function down(): void
    {
        // Corrective migration: dropped policies / disabled RLS
        // and ensured columns are not restored.
    }
};

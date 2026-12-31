<?php

namespace Tests\Feature;

use Illuminate\Database\QueryException;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use RuntimeException;
use Tests\Concerns\UsesInMemorySqliteConnection;
use Tests\TestCase;

/**
 * Residual ("partial") fixes for security-audit 2026-12-30
 * findings #80/#81: unique-index definition verification,
 * legacy '' tokens, duplicate tier-name deploy-block handling.
 * MySQL generated-column variants cannot run on SQLite; they are
 * covered by the same definition checks on that driver.
 */
class SecurityAuditPartialsBMigrationsTest extends TestCase
{
    use UsesInMemorySqliteConnection;

    private function runMigration(string $file): void
    {
        $migration = require database_path('migrations/'.$file);
        $migration->up();
    }

    public function test_80_wrong_index_definition_replaced_and_empty_tokens_nullified(): void
    {
        Schema::create('payment_methods', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('user_id');
            $table->string('gateway');
            $table->string('gateway_payment_method_id')->nullable();
            $table->boolean('is_default')->default(false);
            $table->timestamps();
            $table->softDeletes();
        });
        // Right name, wrong definition: non-unique, non-partial.
        DB::statement(
            'CREATE INDEX idx_payment_methods_user_gateway_token '
            .'ON payment_methods (user_id, gateway, gateway_payment_method_id)'
        );

        $userId = (string) Str::uuid();
        $rows = [
            // Two token-less methods: '' must become NULL, both stay.
            ['gateway_payment_method_id' => '', 'deleted_at' => null],
            ['gateway_payment_method_id' => '', 'deleted_at' => null],
            // Active duplicates of a real token: newest kept.
            ['gateway_payment_method_id' => 'AUTH_dup', 'deleted_at' => null],
            ['gateway_payment_method_id' => 'AUTH_dup', 'deleted_at' => null],
            // Trashed duplicate of the same token: allowed.
            ['gateway_payment_method_id' => 'AUTH_dup', 'deleted_at' => now()],
        ];
        foreach ($rows as $i => $row) {
            DB::table('payment_methods')->insert(array_merge($row, [
                'id' => (string) Str::uuid(),
                'user_id' => $userId,
                'gateway' => 'paystack',
                'created_at' => now()->subDays(5 - $i),
                'updated_at' => now()->subDays(5 - $i),
            ]));
        }

        $this->runMigration(
            '2026_08_21_082350_add_unique_payment_method_constraint_step108.php'
        );

        $indexes = collect(Schema::getIndexes('payment_methods'))
            ->where('name', 'idx_payment_methods_user_gateway_token');
        $this->assertCount(1, $indexes);
        $this->assertTrue((bool) $indexes->first()['unique']);
        $this->assertSame(2, DB::table('payment_methods')
            ->whereNull('gateway_payment_method_id')
            ->whereNull('deleted_at')->count());
        $this->assertSame(1, DB::table('payment_methods')
            ->where('gateway_payment_method_id', 'AUTH_dup')
            ->whereNull('deleted_at')->count());

        // Active duplicate now rejected by the database itself.
        $this->expectException(QueryException::class);
        DB::table('payment_methods')->insert([
            'id' => (string) Str::uuid(),
            'user_id' => $userId,
            'gateway' => 'paystack',
            'gateway_payment_method_id' => 'AUTH_dup',
            'created_at' => now(), 'updated_at' => now(),
        ]);
    }

    public function test_81_duplicate_names_block_with_sample_then_rerun_converges(): void
    {
        Schema::create('ticket_tiers', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('event_id')->nullable();
            $table->string('name')->nullable();
            $table->timestamps();
            $table->softDeletes();
        });
        DB::table('ticket_tiers')->insert([
            ['event_id' => 1, 'name' => 'GA'],
            ['event_id' => 1, 'name' => 'GA'],
            // NULL names are distinct under a unique index and
            // must not false-block the deploy on their own.
            ['event_id' => 1, 'name' => null],
            ['event_id' => 1, 'name' => null],
        ]);

        try {
            $this->runMigration(
                '2026_09_16_000004_fix_ticket_tiers_unique_for_soft_deletes.php'
            );
            $this->fail('Expected RuntimeException for duplicate active tier names');
        } catch (RuntimeException $e) {
            $this->assertStringContainsString("event 1 name 'GA' x2", $e->getMessage());
            $this->assertStringContainsString('De-duplicate tier names, then re-run', $e->getMessage());
        }
        $this->assertFalse(Schema::hasIndex(
            'ticket_tiers', 'ticket_tiers_event_name_deleted_at_unique'
        ));

        DB::table('ticket_tiers')->where('id', 2)->update(['deleted_at' => now()]);
        $this->runMigration(
            '2026_09_16_000004_fix_ticket_tiers_unique_for_soft_deletes.php'
        );

        $indexes = collect(Schema::getIndexes('ticket_tiers'))
            ->where('name', 'ticket_tiers_event_name_deleted_at_unique');
        $this->assertCount(1, $indexes);
        $this->assertTrue((bool) $indexes->first()['unique']);

        // Re-run is a no-op; a trashed tier may share the name,
        // an active duplicate may not.
        $this->runMigration(
            '2026_09_16_000004_fix_ticket_tiers_unique_for_soft_deletes.php'
        );
        DB::table('ticket_tiers')->insert([
            'event_id' => 1, 'name' => 'GA', 'deleted_at' => now(),
        ]);
        $this->expectException(QueryException::class);
        DB::table('ticket_tiers')->insert(['event_id' => 1, 'name' => 'GA']);
    }

    public function test_81_wrong_index_definition_and_old_unique_swapped(): void
    {
        Schema::create('ticket_tiers', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('event_id');
            $table->string('name');
            $table->timestamps();
            $table->softDeletes();
            $table->unique(['event_id', 'name']);
        });
        // Right name, wrong definition: non-unique.
        DB::statement(
            'CREATE INDEX ticket_tiers_event_name_deleted_at_unique '
            .'ON ticket_tiers (event_id, name)'
        );
        DB::table('ticket_tiers')->insert([
            ['event_id' => 1, 'name' => 'GA'],
            ['event_id' => 1, 'name' => 'VIP'],
        ]);

        $this->runMigration(
            '2026_09_16_000004_fix_ticket_tiers_unique_for_soft_deletes.php'
        );

        $unique = collect(Schema::getIndexes('ticket_tiers'))
            ->filter(fn ($i) => ! empty($i['unique']) && empty($i['primary']))
            ->map(fn ($i) => $i['name'])
            ->values()
            ->all();
        $this->assertSame(['ticket_tiers_event_name_deleted_at_unique'], $unique);

        // Soft-deleted name reuse works after the swap.
        DB::table('ticket_tiers')->where('name', 'GA')
            ->update(['deleted_at' => now()]);
        DB::table('ticket_tiers')->insert(['event_id' => 1, 'name' => 'GA']);
        $this->assertSame(1, DB::table('ticket_tiers')
            ->where('name', 'GA')->whereNull('deleted_at')->count());
    }
}

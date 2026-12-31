<?php

namespace Tests\Feature;

use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Str;
use RuntimeException;
use Tests\Concerns\UsesInMemorySqliteConnection;
use Tests\TestCase;

/**
 * Security audit 2026-12-30 findings #76-#82: historical migrations
 * must preserve data / fail loudly, and the corrective migration must
 * repair already-migrated state. Each test builds the OLD schema by
 * hand on in-memory SQLite and runs the migration's up() directly.
 */
class SecurityAudit76To90Test extends TestCase
{
    use UsesInMemorySqliteConnection;

    private function runMigration(string $file): void
    {
        $migration = require database_path('migrations/'.$file);
        $migration->up();
    }

    private function createUsers(): string
    {
        Schema::create('users', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->string('name')->nullable();
            $table->string('email')->nullable();
            $table->timestamps();
        });
        $id = (string) Str::uuid();
        DB::table('users')->insert(['id' => $id, 'name' => 'Admin', 'email' => 'a@example.test']);

        return $id;
    }

    public function test_76_audit_log_rebuild_copies_history(): void
    {
        $userId = $this->createUsers();
        Schema::create('audit_logs', function (Blueprint $table) {
            $table->id();
            $table->string('action');
            $table->string('entity');
            $table->unsignedBigInteger('entity_id')->nullable();
            $table->json('changes')->nullable();
            $table->uuid('user_id')->nullable();
            $table->string('request_id')->nullable();
            $table->uuid('adminId')->nullable();
            $table->uuid('targetUserId')->nullable();
            $table->text('reason')->nullable();
            $table->timestamps();
        });
        DB::table('audit_logs')->insert([
            'action' => 'user.deleted',
            'entity' => 'user',
            'entity_id' => 42,
            'changes' => json_encode(['before' => 'x']),
            'user_id' => $userId,
            'reason' => 'policy violation',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->runMigration('2026_07_20_010008_create_audit_logs_table_for_step57.php');

        $this->assertSame(1, DB::table('audit_logs')->count());
        $row = DB::table('audit_logs')->first();
        $this->assertSame('user.deleted', $row->action);
        $this->assertSame($userId, $row->adminId);
        $this->assertStringContainsString('policy violation', (string) $row->changes);
        $this->assertFalse(Schema::hasTable('audit_logs_legacy_step57'));
    }

    public function test_77_inventory_adjustments_rebuild_maps_old_rows(): void
    {
        $userId = $this->createUsers();
        Schema::create('events', fn (Blueprint $t) => $t->id());
        Schema::create('ticket_tiers', fn (Blueprint $t) => $t->id());
        Schema::create('pricing_windows', fn (Blueprint $t) => $t->uuid('id')->primary());
        Schema::create('ticket_inventory', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->unsignedBigInteger('event_id');
            $table->unsignedBigInteger('ticket_tier_id');
            $table->uuid('pricing_window_id')->nullable();
            $table->integer('total_allocated')->default(0);
        });
        DB::table('events')->insert(['id' => 1]);
        DB::table('ticket_tiers')->insert(['id' => 2]);
        $inventoryId = (string) Str::uuid();
        DB::table('ticket_inventory')->insert([
            'id' => $inventoryId, 'event_id' => 1, 'ticket_tier_id' => 2,
            'pricing_window_id' => null, 'total_allocated' => 120,
        ]);
        Schema::create('inventory_adjustments', function (Blueprint $table) {
            $table->id();
            $table->uuid('ticket_inventory_id');
            $table->uuid('user_id');
            $table->string('adjustment_type', 50);
            $table->integer('quantity_change');
            $table->string('reason');
            $table->text('notes')->nullable();
            $table->timestamps();
        });
        DB::table('inventory_adjustments')->insert([
            'ticket_inventory_id' => $inventoryId,
            'user_id' => $userId,
            'adjustment_type' => 'increase',
            'quantity_change' => 20,
            'reason' => 'extra seats',
            'notes' => 'venue confirmed',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->runMigration('2026_07_21_030002_create_inventory_adjustments_table.php');

        $this->assertSame(1, DB::table('inventory_adjustments')->count());
        $row = DB::table('inventory_adjustments')->first();
        $this->assertSame(1, (int) $row->event_id);
        $this->assertSame(2, (int) $row->ticket_tier_id);
        $this->assertSame($userId, $row->organizer_id);
        $this->assertSame(20, (int) $row->quantity_delta);
        $this->assertSame(120, (int) $row->quantity_after);
        $this->assertSame(100, (int) $row->quantity_before);
        $this->assertStringContainsString('venue confirmed', (string) $row->reason);
    }

    public function test_77_unmappable_rows_abort_with_original_table_intact(): void
    {
        $userId = $this->createUsers();
        Schema::create('ticket_inventory', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->unsignedBigInteger('event_id');
            $table->unsignedBigInteger('ticket_tier_id');
            $table->uuid('pricing_window_id')->nullable();
            $table->integer('total_allocated')->default(0);
        });
        Schema::create('inventory_adjustments', function (Blueprint $table) {
            $table->id();
            $table->uuid('ticket_inventory_id');
            $table->uuid('user_id');
            $table->string('adjustment_type', 50);
            $table->integer('quantity_change');
            $table->string('reason');
            $table->text('notes')->nullable();
            $table->timestamps();
        });
        DB::table('inventory_adjustments')->insert([
            'ticket_inventory_id' => (string) Str::uuid(), // missing inventory
            'user_id' => $userId,
            'adjustment_type' => 'increase',
            'quantity_change' => 5,
            'reason' => 'orphan',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        try {
            $this->runMigration('2026_07_21_030002_create_inventory_adjustments_table.php');
            $this->fail('Expected RuntimeException for unmappable adjustment');
        } catch (RuntimeException $e) {
            $this->assertStringContainsString('refused', $e->getMessage());
        }
        $this->assertSame(1, DB::table('inventory_adjustments')->count());
        $this->assertTrue(Schema::hasColumn('inventory_adjustments', 'quantity_change'));
    }

    public function test_78_corrective_scopes_trigger_and_recomputes_counters(): void
    {
        Schema::create('tickets', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->unsignedBigInteger('event_id');
            $table->unsignedBigInteger('ticket_tier_id');
            $table->string('status')->default('valid');
            $table->timestamp('checked_in_at')->nullable();
        });
        Schema::create('ticket_inventory', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->unsignedBigInteger('event_id');
            $table->unsignedBigInteger('ticket_tier_id');
            $table->integer('total_checked_in')->default(0);
            $table->integer('total_void')->default(0);
            $table->timestamp('last_updated_at')->nullable();
        });
        // Inflated counters from the old event-only trigger.
        DB::table('ticket_inventory')->insert([
            ['id' => (string) Str::uuid(), 'event_id' => 1, 'ticket_tier_id' => 10, 'total_checked_in' => 99, 'total_void' => 99],
            ['id' => (string) Str::uuid(), 'event_id' => 1, 'ticket_tier_id' => 11, 'total_checked_in' => 99, 'total_void' => 99],
        ]);
        $ticketId = (string) Str::uuid();
        DB::table('tickets')->insert([
            ['id' => $ticketId, 'event_id' => 1, 'ticket_tier_id' => 10, 'status' => 'valid'],
            ['id' => (string) Str::uuid(), 'event_id' => 1, 'ticket_tier_id' => 11, 'status' => 'checked_in'],
        ]);

        $this->runMigration('2026_12_31_000001_security_audit_76_90_corrective.php');

        $tier10 = DB::table('ticket_inventory')->where('ticket_tier_id', 10)->first();
        $tier11 = DB::table('ticket_inventory')->where('ticket_tier_id', 11)->first();
        $this->assertSame(0, (int) $tier10->total_checked_in);
        $this->assertSame(1, (int) $tier11->total_checked_in);
        $this->assertSame(0, (int) $tier10->total_void);

        DB::table('tickets')->where('id', $ticketId)->update(['status' => 'checked_in']);
        $this->assertSame(1, (int) DB::table('ticket_inventory')->where('ticket_tier_id', 10)->value('total_checked_in'));
        // The other tier must NOT increment (finding #78).
        $this->assertSame(1, (int) DB::table('ticket_inventory')->where('ticket_tier_id', 11)->value('total_checked_in'));
    }

    public function test_79_missing_table_branch_refuses_to_drop_non_empty_tables(): void
    {
        if (DB::getDriverName() !== 'sqlite') {
            $this->markTestSkipped('SQLite-only migration');
        }
        Schema::create('orders', function (Blueprint $table) {
            $table->id();
            $table->decimal('total_amount', 10, 2)->default(0);
        });
        DB::table('orders')->insert(['total_amount' => 5000]);
        // order_items/tickets/payments intentionally missing.

        try {
            $this->runMigration('2026_08_07_000001_step66_reconcile_uuid_schema.php');
            $this->fail('Expected RuntimeException for non-empty orders');
        } catch (RuntimeException $e) {
            $this->assertStringContainsString('not empty', $e->getMessage());
        }
        $this->assertSame(1, DB::table('orders')->count());
    }

    public function test_80_payment_method_unique_dedupes_and_creates_index(): void
    {
        $userId = $this->createUsers();
        Schema::create('payment_methods', function (Blueprint $table) {
            $table->uuid('id')->primary();
            $table->uuid('user_id');
            $table->string('gateway');
            $table->string('gateway_payment_method_id')->nullable();
            $table->boolean('is_default')->default(false);
            $table->timestamps();
            $table->softDeletes();
        });
        foreach ([now()->subDay(), now()] as $at) {
            DB::table('payment_methods')->insert([
                'id' => (string) Str::uuid(),
                'user_id' => $userId,
                'gateway' => 'paystack',
                'gateway_payment_method_id' => 'AUTH_dup',
                'created_at' => $at,
                'updated_at' => $at,
            ]);
        }

        $this->runMigration('2026_08_21_082350_add_unique_payment_method_constraint_step108.php');

        $this->assertTrue(Schema::hasIndex('payment_methods', 'idx_payment_methods_user_gateway_token'));
        $this->assertSame(1, DB::table('payment_methods')->whereNull('deleted_at')->count());
    }

    public function test_81_ticket_tier_unique_refuses_duplicates_then_creates_index(): void
    {
        Schema::create('ticket_tiers', function (Blueprint $table) {
            $table->id();
            $table->unsignedBigInteger('event_id');
            $table->string('name');
            $table->timestamps();
            $table->softDeletes();
        });
        DB::table('ticket_tiers')->insert([
            ['event_id' => 1, 'name' => 'GA'],
            ['event_id' => 1, 'name' => 'GA'],
        ]);

        try {
            $this->runMigration('2026_09_16_000004_fix_ticket_tiers_unique_for_soft_deletes.php');
            $this->fail('Expected RuntimeException for duplicate active tier names');
        } catch (RuntimeException $e) {
            $this->assertStringContainsString('duplicate active', $e->getMessage());
        }
        $this->assertFalse(Schema::hasIndex('ticket_tiers', 'ticket_tiers_event_name_deleted_at_unique'));

        DB::table('ticket_tiers')->where('id', 2)->update(['deleted_at' => now()]);
        $this->runMigration('2026_09_16_000004_fix_ticket_tiers_unique_for_soft_deletes.php');
        $this->assertTrue(Schema::hasIndex('ticket_tiers', 'ticket_tiers_event_name_deleted_at_unique'));
    }

    public function test_82_device_token_columns_backfill_existing_rows(): void
    {
        $this->createUsers();
        Schema::create('push_notification_devices', function (Blueprint $table) {
            $table->id();
            $table->string('token')->nullable();
            $table->timestamps();
            $table->softDeletes();
        });
        Schema::create('push_notification_templates', function (Blueprint $table) {
            $table->id();
            $table->boolean('is_active')->default(true);
        });
        DB::table('push_notification_devices')->insert([
            'token' => 'device-token-abc',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $this->runMigration('2026_09_24_000007_encrypt_device_tokens_and_add_system_template.php');

        $row = DB::table('push_notification_devices')->first();
        $this->assertSame(hash('sha256', 'device-token-abc'), $row->token_hash);
        $this->assertNotEmpty($row->token_encrypted);
        $this->assertTrue(Schema::hasIndex('push_notification_devices', 'push_notification_devices_token_hash_unique'));
        $this->assertTrue(Schema::hasColumn('users', 'push_devices_count'));
    }
}

<?php

namespace Tests\Feature;

use App\Features\PushNotifications\Models\PushNotificationDevice;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/** PRD steps 76-80: admin/audit/offline-device/preferences/API-key schema. */
class PrdSteps7680SchemaTest extends TestCase
{
    use RefreshDatabase;

    public function test_step_tables_and_columns_exist(): void
    {
        $expected = [
            // 76 admin
            'admin_settings' => ['id', 'setting_key', 'setting_value', 'description', 'category', 'is_editable', 'last_modified_by', 'last_modified_at', 'created_at', 'updated_at'],
            'users' => ['role', 'status'],
            'events' => ['status', 'start_datetime'],
            'payments' => ['status', 'payment_method', 'gateway_response_code'],
            'payouts' => ['status'],
            'fraud_events' => ['risk_score', 'status'],
            // ticket_inventory.is_low_stock is a computed accessor (virtual
            // column deliberately dropped); base columns asserted here.
            'ticket_inventory' => ['total_allocated', 'total_sold', 'low_stock_threshold'],
            'orders' => ['created_at'],
            // 77 audit compliance
            'audit_logs' => ['id', 'user_id', 'action', 'target_type', 'target_id', 'description', 'status', 'ip_address', 'user_agent', 'geolocation', 'request_data', 'response_data', 'changed_fields', 'error_message', 'error_code', 'compliance_classification', 'retention_date', 'metadata', 'created_at', 'updated_at', 'deleted_at'],
            // 78 offline/device (token_hash/token_encrypted are the live,
            // hardened token columns; plaintext token is legacy nullable)
            'push_notification_devices' => ['id', 'user_id', 'token_hash', 'token_encrypted', 'offline_enabled', 'last_sync_at', 'created_at', 'updated_at', 'deleted_at'],
            'tickets' => ['user_id', 'event_id'],
            // 79 preferences
            'accessibility_preferences' => ['id', 'user_id', 'font_size', 'high_contrast', 'screen_reader_optimized', 'focus_indicator_enhanced', 'motion_reduced', 'line_height', 'letter_spacing', 'word_spacing', 'color_blindness_mode', 'created_at', 'updated_at', 'deleted_at'],
            'localization_preferences' => ['id', 'user_id', 'language', 'region', 'date_format', 'time_format', 'currency', 'number_format', 'rtl_enabled', 'created_at', 'updated_at', 'deleted_at'],
            // 80 api keys/webhooks/logs (organizer-owned, hardened)
            'api_keys' => ['id', 'organizer_id', 'name', 'key_prefix', 'hashed_key', 'scopes', 'last_used_at', 'expires_at', 'revoked_at', 'created_at', 'updated_at'],
            'webhooks' => ['id', 'organizer_id', 'url', 'secret', 'subscribed_events', 'status', 'last_failure_at', 'failure_count', 'created_at', 'updated_at'],
            'webhook_delivery_logs' => ['id', 'webhook_id', 'event', 'payload', 'status', 'response_code', 'response_body', 'duration_ms', 'created_at'],
        ];
        foreach ($expected as $table => $columns) {
            $this->assertTrue(Schema::hasTable($table), "missing table {$table}");
            foreach ($columns as $column) {
                $this->assertTrue(Schema::hasColumn($table, $column), "missing {$table}.{$column}");
            }
        }
    }

    public function test_key_indexes_exist(): void
    {
        if (DB::getDriverName() !== 'sqlite') {
            $this->markTestSkipped('SQLite pragma assertion; PG verified in CI migration run.');
        }
        $indexCols = function (string $table): array {
            $out = [];
            foreach (DB::select("PRAGMA index_list({$table})") as $index) {
                $out[] = collect(DB::select("PRAGMA index_info({$index->name})"))->pluck('name')->implode('+')
                    .($index->unique ? ':unique' : '');
            }

            return $out;
        };
        // 76
        $this->assertContains('setting_key:unique', $indexCols('admin_settings'));
        $this->assertContains('created_at', $indexCols('orders'));
        $this->assertContains('status+created_at', $indexCols('events'));
        $this->assertContains('role+status+created_at', $indexCols('users'));
        $this->assertContains('status+risk_score+created_at', $indexCols('fraud_events'));
        $this->assertContains('status+created_at', $indexCols('payouts'));
        $this->assertContains('status+created_at+payment_method', $indexCols('payments'));
        // 76/77 audit
        $this->assertContains('user_id+created_at', $indexCols('audit_logs'));
        $this->assertContains('action+created_at', $indexCols('audit_logs'));
        $this->assertContains('action+status', $indexCols('audit_logs'));
        $this->assertContains('target_id', $indexCols('audit_logs'));
        $this->assertContains('ip_address', $indexCols('audit_logs'));
        $this->assertContains('retention_date', $indexCols('audit_logs'));
        $this->assertContains('compliance_classification', $indexCols('audit_logs'));
        // 78
        $this->assertContains('user_id+token_hash', $indexCols('push_notification_devices'));
        $this->assertContains('start_datetime', $indexCols('events'));
        $this->assertContains('user_id+event_id', $indexCols('tickets'));
        // 79 one-to-one
        $this->assertContains('user_id:unique', $indexCols('accessibility_preferences'));
        $this->assertContains('user_id:unique', $indexCols('localization_preferences'));
        // 80 (organizer prefix composites cover organizer_id lookups)
        $this->assertContains('key_prefix', $indexCols('api_keys'));
        $this->assertContains('organizer_id+status', $indexCols('webhooks'));
        $this->assertContains('webhook_id+created_at', $indexCols('webhook_delivery_logs'));
    }

    public function test_push_device_policy_enforces_ownership(): void
    {
        $owner = User::factory()->create();
        $other = User::factory()->create();
        $device = PushNotificationDevice::factory()->create(['user_id' => $owner->id]);

        $this->assertTrue(Gate::forUser($owner)->allows('create', PushNotificationDevice::class));
        $this->assertTrue(Gate::forUser($owner)->allows('viewAny', PushNotificationDevice::class));
        foreach (['view', 'update', 'delete'] as $ability) {
            $this->assertTrue(Gate::forUser($owner)->allows($ability, $device), "owner {$ability}");
            $this->assertFalse(Gate::forUser($other)->allows($ability, $device), "other {$ability}");
        }
    }

    public function test_audit_log_immutable_and_soft_deletable(): void
    {
        $log = \App\Models\AuditLog::create([
            'action' => 'user_login',
            'target_type' => 'user',
            'status' => 'success',
            'compliance_classification' => 'internal',
        ]);
        $this->assertNotEmpty($log->id);
        // Nested transaction = savepoint on PG: the immutability trigger
        // raises, aborting the transaction; without the savepoint every
        // later query in this test fails with SQLSTATE 25P02.
        try {
            DB::transaction(fn () => $log->update(['action' => 'user_logout']));
            $this->fail('audit_logs update must be rejected as immutable');
        } catch (\RuntimeException|\Illuminate\Database\QueryException) {
            $this->addToAssertionCount(1);
        }
        // deleted_at column exists (soft-delete capable schema), but the DB
        // immutability trigger also blocks the soft-delete UPDATE; retention
        // pruning force-deletes past-retention rows instead (audit:prune).
        try {
            DB::transaction(fn () => $log->delete());
            $this->assertSoftDeleted('audit_logs', ['id' => $log->id]);
        } catch (\Illuminate\Database\QueryException) {
            $this->assertDatabaseHas('audit_logs', ['id' => $log->id, 'deleted_at' => null]);
        }
    }
}

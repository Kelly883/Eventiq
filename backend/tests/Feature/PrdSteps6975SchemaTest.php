<?php

namespace Tests\Feature;

use App\Features\Dashboard\Models\UserDashboardPreference;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/** PRD steps 69-75: dashboard prefs/QR/checkin/email/push/refund/payout schema. */
class PrdSteps6975SchemaTest extends TestCase
{
    use RefreshDatabase;

    public function test_step_tables_and_columns_exist(): void
    {
        $expected = [
            'user_dashboard_preferences' => ['user_id', 'default_ticket_filter', 'default_date_range', 'show_recommendations', 'show_activity_feed', 'auto_refresh_enabled'],
            'tickets' => ['qr_code_data', 'qr_code_secret', 'qr_code_generated_at', 'qr_code_expires_at', 'checked_in_at', 'checked_in_by', 'qr_code_scanned_count', 'last_qr_scan_at', 'ticket_id', 'attendee_name', 'attendee_email', 'tier', 'status'],
            'fraud_events' => ['ticket_id', 'event_id', 'fraud_type', 'detected_at', 'first_check_in_at', 'first_check_in_by', 'second_check_in_at', 'second_check_in_by', 'risk_level', 'notes'],
            'audit_logs' => ['user_id', 'action', 'metadata', 'created_at'],
            // total_available is a computed accessor, not a column (asserted below).
            'ticket_inventory' => ['event_id', 'total_allocated', 'total_sold', 'total_checked_in', 'total_void', 'last_updated_at'],
            'analytics_events_metrics' => ['event_id', 'total_tickets_sold', 'total_checked_in', 'check_in_rate', 'last_updated_at'],
            'email_templates' => ['name', 'type', 'subject', 'html_body', 'mjml_body', 'variables', 'is_active'],
            'delivery_preferences' => ['event_cancellations', 'refund_confirmations', 'promotional_offers', 'push_notifications_enabled', 'push_order_confirmation', 'push_event_reminder', 'push_checkin_alert', 'push_promotional_offers'],
            'push_notification_devices' => ['user_id', 'token', 'provider', 'device_type'],
            'push_notification_templates' => ['name', 'type', 'title', 'body', 'variables', 'is_active'],
            'refund_requests' => ['ticket_id', 'order_id', 'user_id', 'event_id', 'original_amount', 'refund_amount', 'refund_percentage', 'reason', 'status', 'approved_by', 'approved_at', 'payment_gateway_refund_id', 'appeal_count'],
            'refund_policies' => ['event_id', 'organizer_id', 'refund_window_days', 'refund_percentage_before_event', 'allow_refunds_after_event_start', 'allowed_refund_methods', 'requires_approval'],
            'refund_appeals' => ['refund_request_id', 'user_id', 'appeal_reason', 'status'],
            'settlement_policies' => ['organizer_tier', 'platform_commission_percentage', 'processing_fee_percentage', 'payout_frequency', 'minimum_payout_threshold', 'payout_hold_days', 'allowed_payout_methods', 'is_active'],
            'payouts' => ['organizer_id', 'settlement_period_start_date', 'settlement_period_end_date', 'gross_revenue', 'refunds_deducted', 'net_revenue', 'payout_amount', 'status', 'approved_by', 'retry_count', 'next_retry_at'],
            'payout_calculations' => ['payout_id', 'organizer_id', 'calculation_details', 'calculated_at'],
        ];
        $inventory = new \App\Features\Inventory\Models\TicketInventory([
            'total_allocated' => 100, 'total_sold' => 30,
        ]);
        $this->assertSame(70, $inventory->total_available);

        foreach ($expected as $table => $columns) {
            $this->assertTrue(Schema::hasTable($table), "missing table {$table}");
            foreach ($columns as $column) {
                $this->assertTrue(Schema::hasColumn($table, $column), "missing {$table}.{$column}");
            }
        }
    }

    public function test_dashboard_preferences_one_per_user_and_relation(): void
    {
        $user = User::factory()->create();
        $pref = UserDashboardPreference::create(['user_id' => $user->id]);
        $this->assertTrue($pref->user->is($user));
        $this->expectException(\Illuminate\Database\QueryException::class);
        UserDashboardPreference::create(['user_id' => $user->id]);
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
        $this->assertContains('user_id:unique', $indexCols('user_dashboard_preferences'));
        $this->assertContains('event_id+status', $indexCols('tickets'));
        $this->assertContains('event_id+checked_in_at', $indexCols('tickets'));
        $this->assertContains('user_id+status', $indexCols('refund_requests'));
        $this->assertContains('event_id+status', $indexCols('refund_requests'));
        $this->assertContains('type+is_active', $indexCols('email_templates'));
    }
}

<?php

namespace Tests\Feature;

use App\Models\AnalyticsEventsMetric;
use App\Models\Event;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Tests\TestCase;

/** PRD steps 61-68: inventory/analytics/dashboard/events/calendar/orders/fraud/delivery schema. */
class PrdSteps6168SchemaTest extends TestCase
{
    use RefreshDatabase;

    public function test_step_tables_columns_and_indexes_exist(): void
    {
        $expected = [
            'ticket_inventory' => ['event_id', 'ticket_tier_id', 'total_allocated', 'total_sold', 'low_stock_threshold', 'last_updated_at'],
            'inventory_adjustments' => ['event_id', 'ticket_tier_id', 'pricing_window_id', 'organizer_id', 'adjustment_type', 'quantity_before', 'quantity_after', 'quantity_delta', 'reason'],
            'analytics_events_metrics' => ['event_id', 'organizer_id', 'total_revenue', 'total_tickets_sold', 'conversion_rate', 'peak_sales_hour', 'top_ticket_tier_id'],
            'analytics_sales_timeline' => ['event_id', 'ticket_tier_id', 'pricing_window_id', 'sale_timestamp', 'quantity', 'unit_price', 'total_amount'],
            'analytics_tier_performance' => ['event_id', 'ticket_tier_id', 'total_sold', 'total_revenue', 'percentage_of_total_sales'],
            'organizer_dashboard_preferences' => ['organizer_id', 'default_event_filter', 'default_date_range', 'expanded_event_id', 'show_activity_feed', 'auto_refresh_enabled'],
            'events' => ['status', 'title', 'category', 'start_datetime', 'end_datetime', 'venue_address', 'capacity', 'organizer_id', 'deleted_at'],
            'orders' => ['user_id', 'event_id', 'total_amount', 'currency', 'status', 'payment_intent_id'],
            'order_items' => ['order_id', 'ticket_tier_id', 'quantity', 'unit_price'],
            'tickets' => ['order_id', 'user_id', 'event_id', 'ticket_tier_id', 'qr_code_data', 'status', 'checked_in_at'],
            'payments' => ['order_id', 'payment_intent_id', 'amount', 'currency', 'status', 'gateway', 'gateway_response'],
            'fraud_events' => ['order_id', 'user_id', 'fraud_type', 'risk_score', 'risk_level', 'detection_method', 'fraud_factors', 'status', 'reviewed_by'],
            'delivery_events' => ['ticket_id', 'order_id', 'user_id', 'event_id', 'channel', 'status', 'attempt_count', 'max_attempts', 'fraud_event_id', 'delivery_blocked', 'block_reason', 'error_code'],
            'delivery_preferences' => ['user_id', 'email_enabled', 'sms_enabled', 'dashboard_enabled', 'primary_method', 'delivery_timing'],
        ];
        foreach ($expected as $table => $columns) {
            $this->assertTrue(Schema::hasTable($table), "missing table {$table}");
            foreach ($columns as $column) {
                $this->assertTrue(Schema::hasColumn($table, $column), "missing {$table}.{$column}");
            }
        }
        // Calendar availability view (step 65)
        if (DB::getDriverName() === 'sqlite') {
            $views = collect(DB::select("select name from sqlite_master where type='view'"))->pluck('name');
            $this->assertTrue($views->contains(fn ($v) => str_contains($v, 'calendar')), 'calendar view missing');
        }
    }

    public function test_tickets_and_inventory_adjustments_have_foreign_keys(): void
    {
        if (DB::getDriverName() !== 'sqlite') {
            $this->markTestSkipped('SQLite pragma assertion; PG verified in CI migration run.');
        }
        $ticketFks = collect(DB::select('PRAGMA foreign_key_list(tickets)'))->pluck('from')->all();
        foreach (['order_id', 'user_id', 'event_id', 'ticket_tier_id'] as $col) {
            $this->assertContains($col, $ticketFks, "tickets.{$col} FK missing");
        }
        $adjFks = collect(DB::select('PRAGMA foreign_key_list(inventory_adjustments)'))->pluck('from')->all();
        $this->assertContains('organizer_id', $adjFks);
    }

    public function test_event_creation_auto_creates_analytics_metric(): void
    {
        $event = Event::factory()->create();
        $this->assertTrue(
            AnalyticsEventsMetric::where('event_id', $event->id)->exists(),
            'EventObserver did not create analytics_events_metrics row'
        );
    }
}

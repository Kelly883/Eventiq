/**
 * Canonical TypeScript shapes for organizer sales analytics.
 *
 * These mirror the backend contract exactly (see
 * backend/app/Features/Analytics/Controllers/AnalyticsController.php):
 * money is always grouped per currency and currencies are never summed,
 * and there are deliberately no page-view / conversion fields because
 * nothing in the system writes them.
 */

/** Per-currency totals for one event (or one comparison row). */
export interface AnalyticsMetrics {
  currency: string;
  gross: number;
  refunds: number;
  net: number;
  orders: number;
  tickets_sold: number;
  tickets_refunded: number;
  net_tickets: number;
}

/** One bucket of the sales timeline, per currency. */
export interface SalesTimelineEntry {
  bucket: string;
  currency: string;
  gross: number;
  refunds: number;
  net: number;
  tickets_sold: number;
  net_tickets: number;
}

/** Per-ticket-tier performance, per currency. */
export interface TierPerformance {
  tier_id: number | string;
  name: string;
  currency: string;
  gross: number;
  refunds: number;
  net: number;
  tickets_sold: number;
  tickets_refunded: number;
  net_tickets: number;
}

export interface AnalyticsRange {
  start_date: string;
  end_date: string;
  timezone: string;
  interval: string;
}

export interface CurrencyTrend {
  currency: string;
  revenueTrend: 'up' | 'down' | 'flat';
  ticketsTrend: 'up' | 'down' | 'flat';
  previousNet: number;
  previousNetTickets: number;
}

export interface AnalyticsSummary {
  event: { id: number | string; title: string };
  range: AnalyticsRange;
  totals_by_currency: AnalyticsMetrics[];
  timeline: SalesTimelineEntry[];
  tiers: TierPerformance[];
  available_tiers: Array<{ tier_id: number | string; name: string }>;
  tier_id: number | null;
  trends_by_currency: CurrencyTrend[];
  lastUpdatedAt: string | null;
}

export interface BreakdownRow {
  orders: number;
  gross: number;
  currency: string;
}

export interface DetailedAnalytics extends AnalyticsSummary {
  breakdowns: {
    by_status: Array<BreakdownRow & { status: string }>;
    by_payment_method: Array<BreakdownRow & { method: string }>;
  };
  /** Step 197 tabs, all computed server-side from real orders. */
  tabs: {
    transactions: Array<{
      id: number | string;
      created_at: string;
      status: string;
      currency: string;
      total: number;
      gateway: string;
      tickets: number;
    }>;
    transactions_total: number;
    transactions_page: number;
    transactions_per_page: number;
    transactions_last_page: number;
    funnel: Array<{ stage: string; count: number }>;
    cohorts: { buyers: number; repeat_buyers: number; first_time_buyers: number };
    pricing: Array<{
      tier_id: number | string;
      name: string;
      price: number;
      capacity: number | null;
      sold_count: number;
      tickets_sold: number;
      revenue: number;
      sell_through: number | null;
    }>;
    channels: Array<BreakdownRow & { channel: string }>;
  };
}

export interface ComparisonEvent {
  event_id: number | string;
  title: string;
  totals_by_currency: AnalyticsMetrics[];
}

export interface AnalyticsComparison {
  range: AnalyticsRange;
  events: ComparisonEvent[];
}

export interface OrganizerEventOption {
  id: number;
  title: string;
}

/** Intervals the sales-velocity endpoint accepts (hourly is capped at 31 days server-side). */
export type SalesVelocityInterval = 'hourly' | 'daily' | 'weekly';

export interface SalesVelocityEntry {
  date: string;
  currency: string;
  ticketsSold: number;
  revenue: number;
  refunds: number;
  net: number;
  netTickets: number;
}

export interface SalesVelocityResult {
  interval: SalesVelocityInterval;
  range: AnalyticsRange;
  data: SalesVelocityEntry[];
  hasData: boolean;
}

// Backwards-compatible aliases for the names used before types/ existed.
export type CurrencyTotals = AnalyticsMetrics;
export type TimelineBucket = SalesTimelineEntry;
export type TierTotals = TierPerformance;

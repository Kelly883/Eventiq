import { api } from '../../../lib/api';
import { isValidAnalyticsRange, RANGE_ORDER_ERROR, type AnalyticsRangeParams } from '../utils/analyticsParams';

/**
 * Organizer analytics API client.
 *
 * Contract (backend implements exactly this):
 *   GET /organizer/events/{id}/analytics/summary
 *   GET /organizer/events/{id}/analytics/detailed   (summary + breakdowns)
 *   GET /organizer/events/{id}/analytics/export     (CSV download)
 *   GET /organizer/analytics/comparison?event_ids=1,2
 *   GET /organizer/events/{id}/analytics/sales-velocity?interval=hourly|daily|weekly
 * All take startDate, endDate, timezone, interval=day|week|month.
 * Money is always grouped per currency; currencies are never summed.
 */

export type {
  AnalyticsComparison,
  AnalyticsMetrics,
  AnalyticsRange,
  AnalyticsSummary,
  BreakdownRow,
  ComparisonEvent,
  CurrencyTotals,
  DetailedAnalytics,
  OrganizerEventOption,
  SalesTimelineEntry,
  SalesVelocityEntry,
  SalesVelocityInterval,
  SalesVelocityResult,
  TierPerformance,
  TierTotals,
  TimelineBucket,
} from '../types';
import type {
  AnalyticsComparison,
  AnalyticsRange,
  AnalyticsSummary,
  CurrencyTotals,
  DetailedAnalytics,
  OrganizerEventOption,
  SalesVelocityInterval,
  SalesVelocityResult,
} from '../types';

type Raw = Record<string, unknown>;

// Laravel decimal columns can serialize as strings; coerce defensively so
// rendering/formatting always sees numbers.
const num = (value: unknown): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const str = (value: unknown, fallback = ''): string =>
  value === null || value === undefined ? fallback : String(value);

function normalizeTotals(raw: unknown): CurrencyTotals[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((row: Raw) => ({
    currency: str(row.currency, 'NGN').toUpperCase(),
    gross: num(row.gross),
    refunds: num(row.refunds),
    net: num(row.net),
    orders: num(row.orders),
    tickets_sold: num(row.tickets_sold),
    tickets_refunded: num(row.tickets_refunded),
    net_tickets: num(row.net_tickets),
  }));
}

function normalizeRange(raw: Raw | undefined, params: AnalyticsRangeParams): AnalyticsRange {
  return {
    start_date: str(raw?.start_date, params.startDate),
    end_date: str(raw?.end_date, params.endDate),
    timezone: str(raw?.timezone, params.timezone),
    interval: str(raw?.interval, params.interval),
  };
}

function normalizeSummary(raw: Raw, params: AnalyticsRangeParams): AnalyticsSummary {
  const event = (raw.event ?? {}) as Raw;
  return {
    event: { id: (event.id as number | string) ?? '', title: str(event.title, 'Event') },
    range: normalizeRange(raw.range as Raw | undefined, params),
    totals_by_currency: normalizeTotals(raw.totals_by_currency),
    timeline: Array.isArray(raw.timeline)
      ? raw.timeline.map((row: Raw) => ({
          bucket: str(row.bucket),
          currency: str(row.currency, 'NGN').toUpperCase(),
          gross: num(row.gross),
          refunds: num(row.refunds),
          net: num(row.net),
          tickets_sold: num(row.tickets_sold),
          net_tickets: num(row.net_tickets),
        }))
      : [],
    trends_by_currency: Array.isArray(raw.trends_by_currency)
      ? raw.trends_by_currency.map((row: Raw) => ({
          currency: str(row.currency, 'NGN').toUpperCase(),
          revenueTrend: (['up', 'down', 'flat'].includes(str(row.revenueTrend))
            ? str(row.revenueTrend) : 'flat') as 'up' | 'down' | 'flat',
          ticketsTrend: (['up', 'down', 'flat'].includes(str(row.ticketsTrend))
            ? str(row.ticketsTrend) : 'flat') as 'up' | 'down' | 'flat',
          previousNet: num(row.previousNet),
          previousNetTickets: num(row.previousNetTickets),
        }))
      : [],
    lastUpdatedAt: raw.lastUpdatedAt ? str(raw.lastUpdatedAt) : null,
    available_tiers: Array.isArray(raw.available_tiers)
      ? raw.available_tiers.map((row: Raw) => ({
          tier_id: (row.tier_id as number | string) ?? '',
          name: str(row.name, 'Ticket tier'),
        }))
      : [],
    tier_id: raw.tier_id == null ? null : num(raw.tier_id),
    tiers: Array.isArray(raw.tiers)
      ? raw.tiers.map((row: Raw) => ({
          tier_id: (row.tier_id as number | string) ?? '',
          name: str(row.name, 'Ticket tier'),
          currency: str(row.currency, 'NGN').toUpperCase(),
          gross: num(row.gross),
          refunds: num(row.refunds),
          net: num(row.net),
          tickets_sold: num(row.tickets_sold),
          tickets_refunded: num(row.tickets_refunded),
          net_tickets: num(row.net_tickets),
        }))
      : [],
  };
}

function unwrap(response: { data: unknown }): Raw {
  const data = (response.data ?? {}) as Raw;
  return ((data.data as Raw) ?? data) as Raw;
}

function rangeQuery(params: AnalyticsRangeParams) {
  return {
    startDate: params.startDate,
    endDate: params.endDate,
    timezone: params.timezone,
    interval: params.interval,
  };
}

export function filenameFromContentDisposition(
  header: string | undefined,
  fallback: string,
): string {
  if (!header) return fallback;
  const utf8 = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1].trim());
    } catch {
      return utf8[1].trim();
    }
  }
  const plain = header.match(/filename="?([^";]+)"?/i);
  return plain ? plain[1].trim() : fallback;
}

export const analyticsService = {
  async getSummary(
    eventId: string | number,
    params: AnalyticsRangeParams,
    extra: { tierId?: number | string | null } = {},
  ): Promise<AnalyticsSummary> {
    const response = await api.get(`/organizer/events/${eventId}/analytics/summary`, {
      params: { ...rangeQuery(params), ...(extra.tierId ? { tier_id: extra.tierId } : {}) },
    });
    return normalizeSummary(unwrap(response), params);
  },

  async getDetailed(
    eventId: string | number,
    params: AnalyticsRangeParams,
    extra: {
      tierId?: number | string | null;
      transactionsPage?: number;
      transactionsPerPage?: number;
    } = {},
  ): Promise<DetailedAnalytics> {
    const response = await api.get(`/organizer/events/${eventId}/analytics/detailed`, {
      params: {
        ...rangeQuery(params),
        ...(extra.tierId ? { tier_id: extra.tierId } : {}),
        ...(extra.transactionsPage ? { transactions_page: extra.transactionsPage } : {}),
        ...(extra.transactionsPerPage ? { transactions_per_page: extra.transactionsPerPage } : {}),
      },
    });
    const raw = unwrap(response);
    const breakdowns = (raw.breakdowns ?? {}) as Raw;
    const rows = (value: unknown) => (Array.isArray(value) ? value : []);
    return {
      ...normalizeSummary(raw, params),
      breakdowns: {
        by_status: rows(breakdowns.by_status).map((row: Raw) => ({
          status: str(row.status, 'unknown'),
          orders: num(row.orders),
          gross: num(row.gross),
          currency: str(row.currency, 'NGN').toUpperCase(),
        })),
        by_payment_method: rows(breakdowns.by_payment_method).map((row: Raw) => ({
          method: str(row.method, 'unknown'),
          orders: num(row.orders),
          gross: num(row.gross),
          currency: str(row.currency, 'NGN').toUpperCase(),
        })),
      },
      tabs: (() => {
        const tabs = (raw.tabs ?? {}) as Raw;
        const cohorts = (tabs.cohorts ?? {}) as Raw;
        return {
          transactions: rows(tabs.transactions).map((row: Raw) => ({
            id: (row.id as number | string) ?? '',
            created_at: str(row.created_at),
            status: str(row.status, 'unknown'),
            currency: str(row.currency, 'NGN').toUpperCase(),
            total: num(row.total),
            gateway: str(row.gateway, 'unknown'),
            tickets: num(row.tickets),
          })),
          transactions_total: num(tabs.transactions_total),
          transactions_page: num(tabs.transactions_page) || 1,
          transactions_per_page: num(tabs.transactions_per_page) || 50,
          transactions_last_page: num(tabs.transactions_last_page) || 1,
          funnel: rows(tabs.funnel).map((row: Raw) => ({
            stage: str(row.stage), count: num(row.count),
          })),
          cohorts: {
            buyers: num(cohorts.buyers),
            repeat_buyers: num(cohorts.repeat_buyers),
            first_time_buyers: num(cohorts.first_time_buyers),
          },
          pricing: rows(tabs.pricing).map((row: Raw) => ({
            tier_id: (row.tier_id as number | string) ?? '',
            name: str(row.name, 'Ticket tier'),
            price: num(row.price),
            capacity: row.capacity == null ? null : num(row.capacity),
            sold_count: num(row.sold_count),
            tickets_sold: num(row.tickets_sold),
            revenue: num(row.revenue),
            sell_through: row.sell_through == null ? null : num(row.sell_through),
          })),
          channels: rows(tabs.channels).map((row: Raw) => ({
            channel: str(row.channel, 'unknown'),
            orders: num(row.orders),
            gross: num(row.gross),
            currency: str(row.currency, 'NGN').toUpperCase(),
          })),
        };
      })(),
    };
  },

  async getComparison(
    eventIds: number[],
    params: AnalyticsRangeParams,
  ): Promise<AnalyticsComparison> {
    const response = await api.get('/organizer/analytics/comparison', {
      params: { event_ids: eventIds.join(','), ...rangeQuery(params) },
    });
    const raw = unwrap(response);
    return {
      range: normalizeRange(raw.range as Raw | undefined, params),
      events: Array.isArray(raw.events)
        ? raw.events.map((row: Raw) => ({
            event_id: (row.event_id as number | string) ?? '',
            title: str(row.title, 'Event'),
            totals_by_currency: normalizeTotals(row.totals_by_currency),
          }))
        : [],
    };
  },

  async getSalesVelocity(
    eventId: string | number,
    params: AnalyticsRangeParams,
    interval: SalesVelocityInterval = 'daily',
  ): Promise<SalesVelocityResult> {
    const response = await api.get(
      `/organizer/events/${eventId}/analytics/sales-velocity`,
      {
        params: {
          startDate: params.startDate,
          endDate: params.endDate,
          timezone: params.timezone,
          interval,
        },
      },
    );
    const raw = (response.data ?? {}) as Raw;
    const rows = Array.isArray(raw.data) ? raw.data : [];
    const data = rows.map((row: Raw) => ({
      date: str(row.date),
      currency: str(row.currency, 'NGN').toUpperCase(),
      ticketsSold: num(row.ticketsSold),
      revenue: num(row.revenue),
      refunds: num(row.refunds),
      net: num(row.net),
      netTickets: num(row.netTickets),
    }));
    return {
      interval,
      range: normalizeRange(raw.range as Raw | undefined, params),
      data,
      hasData: typeof raw.hasData === 'boolean' ? raw.hasData : data.length > 0,
    };
  },

  /**
   * CSV export needs the auth header, so it is fetched as a blob through
   * the api client rather than linked directly.
   */
  async exportCsv(
    eventId: string | number,
    params: AnalyticsRangeParams,
    onProgress?: (percent: number | null) => void,
  ): Promise<{ blob: Blob; filename: string }> {
    return this.exportReport(eventId, params, 'csv', onProgress);
  },

  /** Export the analytics report as CSV or JSON (step 254). */
  async exportReport(
    eventId: string | number,
    params: AnalyticsRangeParams,
    format: 'csv' | 'json',
    onProgress?: (percent: number | null) => void,
  ): Promise<{ blob: Blob; filename: string }> {
    // PRD 309: never send an end-before-start range to the API
    // (backend also 422s); surface the validation error locally.
    if (!isValidAnalyticsRange(params)) {
      throw new Error(RANGE_ORDER_ERROR);
    }
    try {
      const response = await api.get(`/organizer/events/${eventId}/analytics/export`, {
        params: { ...rangeQuery(params), format },
        responseType: 'blob',
        // Real download progress for large exports; percent is null
        // when the server sends no Content-Length (indeterminate).
        onDownloadProgress: (event: { loaded: number; total?: number }) => {
          onProgress?.(
            event.total && event.total > 0
              ? Math.min(100, Math.round((event.loaded / event.total) * 100))
              : null,
          );
        },
      });
      const headers = (response.headers ?? {}) as Record<string, string | undefined>;
      return {
        blob: response.data as Blob,
        filename: filenameFromContentDisposition(
          headers['content-disposition'],
          `event-analytics-${params.startDate}.${format}`,
        ),
      };
    } catch (error) {
      // With responseType blob, an error body arrives as a Blob too;
      // surface the server's message instead of a bare failure.
      const data = (error as { response?: { data?: unknown } })?.response?.data;
      if (data instanceof Blob) {
        try {
          const parsed = JSON.parse(await data.text()) as { message?: string };
          if (parsed.message) throw new Error(parsed.message);
        } catch (parseError) {
          if (parseError instanceof Error && parseError.message) throw parseError;
        }
      }
      throw error;
    }
  },

  /** Organizer's own events, for the comparison selector. */
  async getOrganizerEvents(): Promise<OrganizerEventOption[]> {
    const response = await api.get('/organizer/events', { params: { per_page: 100 } });
    const raw = unwrap(response);
    const rows = Array.isArray(raw) ? raw : [];
    return rows
      .map((row: Raw) => ({ id: num(row.id), title: str(row.title, `Event ${str(row.id)}`) }))
      .filter((event) => Number.isInteger(event.id) && event.id > 0);
  },
};

/** Trigger a browser download for an already-fetched CSV blob. */
export function downloadCsvFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

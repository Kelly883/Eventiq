import { describe, it, expect } from 'vitest';
import { normalizeMetrics, normalizeTrend } from '../useDashboardMetrics';
import {
  normalizeEvent,
  normalizeEventSearch,
  normalizeEventListFilters,
  toEventListParams,
} from '../useEvents';
import { toEventStatusFilter } from '../../utils/dashboardFilters';

describe('normalizeMetrics (orders-based dashboard shape)', () => {
  it('keeps revenue separated by currency and page views untracked', () => {
    const metrics = normalizeMetrics({
      metrics: {
        totalEvents: 4,
        eventsPublished: 3,
        totalTicketsSold: 120,
        ticketsRefunded: 5,
        totalRevenue: 1700,
        revenueByCurrency: [
          { currency: 'NGN', gross: 1600, refunds: 100, net: 1500, orders: 10, tickets_sold: 100, tickets_refunded: 5, net_tickets: 95 },
          { currency: 'USD', gross: 200, refunds: 0, net: 200, orders: 2, tickets_sold: 25, tickets_refunded: 0, net_tickets: 25 },
        ],
        totalPageViews: null,
        pageViewsAvailable: false,
      },
      trends: {
        ticketsSold: { direction: 'up', percentageChange: 10 },
        revenue: { direction: 'up', percentageChange: 5 },
        pageViews: null,
      },
    } as never);

    expect(metrics.revenueByCurrency).toEqual([
      expect.objectContaining({ currency: 'NGN', net: 1500 }),
      expect.objectContaining({ currency: 'USD', net: 200 }),
    ]);
    expect(metrics.totalPageViews).toBeNull();
    expect(metrics.pageViewsAvailable).toBe(false);
    expect(metrics.eventsPublished).toBe(3);
    expect(metrics.totalEvents).toBe(4);
  });

  it('empty metrics do not invent page views', () => {
    const metrics = normalizeMetrics(undefined);
    expect(metrics.revenueByCurrency).toEqual([]);
    expect(metrics.totalPageViews).toBeNull();
  });

  it('all_time null trends stay null, never a fabricated neutral 0%', () => {
    const metrics = normalizeMetrics({
      metrics: { totalEvents: 2, totalTicketsSold: 10 },
      trends: { ticketsSold: null, revenue: null, pageViews: null },
    } as never);
    expect(metrics.revenueTrend).toBeNull();
    expect(metrics.ticketsTrend).toBeNull();
    expect(metrics.pageViewsTrend).toBeNull();
    expect(metrics.eventsTrend).toBeNull();
  });

  it('normalizeTrend passes null/missing through and formats real trends', () => {
    expect(normalizeTrend(null)).toBeNull();
    expect(normalizeTrend(undefined)).toBeNull();
    expect(normalizeTrend({ direction: 'flat', percentageChange: 0 })).toEqual({
      direction: 'neutral',
      percentage: '0%',
    });
    expect(normalizeTrend({ direction: 'down', percentageChange: -12.34 })).toEqual({
      direction: 'down',
      percentage: '-12.3%',
    });
  });
});

describe('event list params (server-side search/status/category)', () => {
  it('sends trimmed search, completed status and category with paging', () => {
    expect(
      toEventListParams(
        { status: 'completed', category: 'concert', search: '  Jazz  ' },
        2,
      ),
    ).toEqual({
      status: 'completed',
      category: 'concert',
      search: 'Jazz',
      page: 2,
      perPage: 20,
    });
  });

  it('omits blank search and all-status/category so the query key is canonical', () => {
    expect(normalizeEventListFilters({ status: 'all', category: 'all', search: '   ' })).toEqual({
      status: undefined,
      category: undefined,
      search: undefined,
    });
    expect(normalizeEventListFilters({})).toEqual(
      normalizeEventListFilters({ status: 'all', search: '' }),
    );
  });

  it('clamps search to the backend 255-char cap', () => {
    expect(normalizeEventSearch('x'.repeat(300))).toHaveLength(255);
    expect(normalizeEventSearch('')).toBeUndefined();
    expect(normalizeEventSearch(null)).toBeUndefined();
  });

  it('maps the Completed UI option to status=completed', () => {
    expect(toEventStatusFilter('completed')).toBe('completed');
    expect(toEventStatusFilter('active')).toBe('published');
    expect(toEventStatusFilter('all')).toBeUndefined();
  });
});

describe('normalizeEvent', () => {
  it('carries revenueByCurrency from the list endpoint', () => {
    const ev = normalizeEvent({
      id: 7,
      title: 'Gala',
      status: 'published',
      capacity: 100,
      ticketsSold: 10,
      revenue: 1700,
      revenueByCurrency: [
        { currency: 'NGN', net: 1500 },
        { currency: 'USD', net: 200 },
      ],
    });
    expect(ev.revenueByCurrency).toEqual([
      expect.objectContaining({ currency: 'NGN', net: 1500 }),
      expect.objectContaining({ currency: 'USD', net: 200 }),
    ]);
  });

  it('carries the row category for the filter dropdown, trimming blanks', () => {
    expect(normalizeEvent({ id: 1, title: 'A', category: ' concert ' }).category).toBe(
      'concert',
    );
    expect(normalizeEvent({ id: 2, title: 'B', category: null }).category).toBeUndefined();
    expect(normalizeEvent({ id: 3, title: 'C', category: '  ' }).category).toBeUndefined();
  });

  it('badges ended published/flagged rows as completed, matching status=completed', () => {
    const past = '2020-01-01T00:00:00.000Z';
    const future = '2999-01-01T00:00:00.000Z';
    expect(
      normalizeEvent({ id: 1, title: 'A', status: 'published', endDatetime: past }).status,
    ).toBe('completed');
    expect(
      normalizeEvent({ id: 2, title: 'B', status: 'flagged', endDatetime: past }).status,
    ).toBe('completed');
    // No end date: backend falls back to start.
    expect(
      normalizeEvent({ id: 3, title: 'C', status: 'published', startDatetime: past }).status,
    ).toBe('completed');
    expect(
      normalizeEvent({ id: 4, title: 'D', status: 'published', endDatetime: future }).status,
    ).toBe('published');
    expect(
      normalizeEvent({ id: 5, title: 'E', status: 'flagged', endDatetime: future }).status,
    ).toBe('flagged');
    expect(
      normalizeEvent({ id: 6, title: 'F', status: 'archived', endDatetime: future }).status,
    ).toBe('completed');
    expect(
      normalizeEvent({ id: 7, title: 'G', status: 'cancelled', endDatetime: past }).status,
    ).toBe('cancelled');
  });
});

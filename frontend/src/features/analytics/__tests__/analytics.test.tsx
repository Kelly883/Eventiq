import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../../lib/api';
import AnalyticsComparisonPage from '../pages/AnalyticsComparisonPage';
import AnalyticsRedirectPage from '../pages/AnalyticsRedirectPage';
import DetailedAnalyticsPage from '../pages/DetailedAnalyticsPage';
import SalesAnalyticsDashboardPage from '../pages/SalesAnalyticsDashboardPage';
import { analyticsService } from '../services/analyticsService';
import {
  analyticsSearch,
  parseAnalyticsParams,
  parseEventIds,
} from '../utils/analyticsParams';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn() },
  showToast: vi.fn(),
}));

const apiGet = vi.mocked(api.get);

const RANGE = {
  startDate: '2026-11-01',
  endDate: '2026-11-30',
  interval: 'week' as const,
  timezone: 'Africa/Lagos',
};

const summaryPayload = {
  data: {
    event: { id: 7, title: 'Lagos Live' },
    range: {
      start_date: '2026-11-01',
      end_date: '2026-11-30',
      timezone: 'Africa/Lagos',
      interval: 'week',
    },
    totals_by_currency: [
      {
        currency: 'NGN',
        gross: '1000.00',
        refunds: 100,
        net: 900,
        orders: 10,
        tickets_sold: 12,
        tickets_refunded: 1,
        net_tickets: 11,
      },
      {
        currency: 'USD',
        gross: 2000,
        refunds: 0,
        net: 2000,
        orders: 4,
        tickets_sold: 4,
        tickets_refunded: 0,
        net_tickets: 4,
      },
    ],
    timeline: [
      {
        bucket: '2026-11-02',
        currency: 'NGN',
        gross: 1000,
        refunds: 100,
        net: 900,
        tickets_sold: 12,
        net_tickets: 11,
      },
    ],
    tiers: [
      {
        tier_id: 3,
        name: 'General Admission',
        currency: 'NGN',
        gross: 1000,
        refunds: 100,
        net: 900,
        tickets_sold: 12,
        tickets_refunded: 1,
        net_tickets: 11,
      },
    ],
  },
};

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

function renderWithProviders(ui: React.ReactElement, initialEntry: string) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        {ui}
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('analytics params', () => {
  it('defaults to the last 30 days by day', () => {
    const { params, invalid } = parseAnalyticsParams('', new Date(2026, 11, 18));
    expect(params.startDate).toBe('2026-11-19');
    expect(params.endDate).toBe('2026-12-18');
    expect(params.interval).toBe('day');
    expect(invalid).toEqual([]);
  });

  it('parses a valid deep link exactly', () => {
    const { params, invalid } = parseAnalyticsParams(
      '?startDate=2026-11-01&endDate=2026-11-30&interval=week&timezone=Africa%2FLagos',
    );
    expect(params).toEqual(RANGE);
    expect(invalid).toEqual([]);
  });

  it('falls back gracefully with notices for invalid params', () => {
    const { params, invalid } = parseAnalyticsParams(
      '?startDate=2026-02-30&endDate=nope&interval=hourly&timezone=Mars%2FOlympus',
      new Date(2026, 11, 18),
    );
    expect(params.startDate).toBe('2026-11-19');
    expect(params.endDate).toBe('2026-12-18');
    expect(params.interval).toBe('day');
    expect(params.timezone).not.toBe('Mars/Olympus');
    expect(invalid).toHaveLength(4);
  });

  it('309: end-before-start keeps entered dates and reports a range error', () => {
    const { params, invalid, rangeError } = parseAnalyticsParams(
      '?startDate=2026-12-01&endDate=2026-11-01',
      new Date(2026, 11, 18),
    );
    // Not silently reset: the user sees/fixes their own input and the
    // query hooks stay disabled (no API call) while rangeError is set.
    expect(params.startDate).toBe('2026-12-01');
    expect(params.endDate).toBe('2026-11-01');
    expect(rangeError).toBe('End date must be on or after start date.');
    expect(invalid).toEqual(['End date must be on or after start date.']);
  });

  it('serializes range plus extras and parses event_ids', () => {
    expect(analyticsSearch(RANGE, { event_ids: '7' })).toContain('event_ids=7');
    expect(analyticsSearch(RANGE)).toContain('interval=week');
    expect(parseEventIds('3, 1,3,0,x')).toEqual({ ids: [3, 1], invalid: true });
    expect(parseEventIds(null)).toEqual({ ids: [], invalid: false });
  });
});

describe('analyticsService URLs', () => {
  it('calls summary/detailed/comparison/export with the contract query', async () => {
    apiGet.mockResolvedValue({ data: summaryPayload, headers: {} } as never);
    const summary = await analyticsService.getSummary(7, RANGE);
    expect(apiGet).toHaveBeenCalledWith('/organizer/events/7/analytics/summary', {
      params: RANGE,
    });
    // Decimal strings from the API are coerced to numbers.
    expect(summary.totals_by_currency[0].gross).toBe(1000);

    apiGet.mockResolvedValue({
      data: {
        data: {
          ...summaryPayload.data,
          breakdowns: {
            by_status: [{ status: 'paid', orders: 10, gross: '1000', currency: 'NGN' }],
            by_payment_method: [{ method: 'card', orders: 10, gross: 1000, currency: 'NGN' }],
          },
        },
      },
      headers: {},
    } as never);
    const detailed = await analyticsService.getDetailed(7, RANGE);
    expect(apiGet).toHaveBeenLastCalledWith('/organizer/events/7/analytics/detailed', {
      params: RANGE,
    });
    expect(detailed.breakdowns.by_status[0].gross).toBe(1000);

    apiGet.mockResolvedValue({
      data: { data: { range: summaryPayload.data.range, events: [] } },
      headers: {},
    } as never);
    await analyticsService.getComparison([7, 9], RANGE);
    expect(apiGet).toHaveBeenLastCalledWith('/organizer/analytics/comparison', {
      params: { event_ids: '7,9', ...RANGE },
    });

    const blob = new Blob(['a,b'], { type: 'text/csv' });
    apiGet.mockResolvedValue({
      data: blob,
      headers: { 'content-disposition': 'attachment; filename="lagos-live.csv"' },
    } as never);
    const exported = await analyticsService.exportCsv(7, RANGE);
    expect(apiGet).toHaveBeenLastCalledWith('/organizer/events/7/analytics/export', {
      params: { ...RANGE, format: 'csv' },
      responseType: 'blob',
      onDownloadProgress: expect.any(Function),
    });
    expect(exported.filename).toBe('lagos-live.csv');
    expect(exported.blob).toBe(blob);
  });

  it('calls sales-velocity with its own interval vocabulary and normalizes rows', async () => {
    apiGet.mockResolvedValue({
      data: {
        success: true,
        interval: 'daily',
        range: summaryPayload.data.range,
        hasData: true,
        data: [
          {
            date: '2026-11-02',
            currency: 'ngn',
            ticketsSold: '12',
            revenue: '1000.00',
            refunds: 100,
            net: 900,
            netTickets: 11,
          },
        ],
      },
      headers: {},
    } as never);
    const velocity = await analyticsService.getSalesVelocity(7, RANGE, 'daily');
    expect(apiGet).toHaveBeenLastCalledWith(
      '/organizer/events/7/analytics/sales-velocity',
      {
        params: {
          startDate: RANGE.startDate,
          endDate: RANGE.endDate,
          timezone: RANGE.timezone,
          interval: 'daily',
        },
      },
    );
    expect(velocity.hasData).toBe(true);
    expect(velocity.data[0]).toEqual({
      date: '2026-11-02',
      currency: 'NGN',
      ticketsSold: 12,
      revenue: 1000,
      refunds: 100,
      net: 900,
      netTickets: 11,
    });
  });
});

describe('analytics pages', () => {
  it('renders per-currency totals without summing currencies, preserves params to detailed', async () => {
    apiGet.mockResolvedValue({ data: summaryPayload, headers: {} } as never);
    renderWithProviders(
      <Routes>
        <Route path="/organizer/events/:eventId/analytics" element={<SalesAnalyticsDashboardPage />} />
        <Route path="/organizer/events/:eventId/analytics/detailed" element={<div>Detailed page</div>} />
      </Routes>,
      '/organizer/events/7/analytics?startDate=2026-11-01&endDate=2026-11-30&interval=week&timezone=Africa%2FLagos',
    );

    expect(await screen.findByText('Lagos Live — Analytics')).toBeInTheDocument();
    expect(screen.getByLabelText('Totals in NGN')).toHaveTextContent('1,000');
    expect(screen.getByLabelText('Totals in USD')).toHaveTextContent('2,000');
    expect(screen.queryByText(/3,000/)).not.toBeInTheDocument();
    // Conversion is honestly unavailable (no page-view writer), never a number.
    expect(screen.getByText(/Conversion rate unavailable: page views are not tracked/)).toBeInTheDocument();
    expect(screen.queryByText(/conversion[^.]*\d+%/i)).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Export Report' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'CSV' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'JSON' })).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/organizer/events/7/analytics/summary', {
      params: RANGE,
    });

    fireEvent.click(screen.getByRole('link', { name: 'View detailed analytics' }));
    expect(await screen.findByText('Detailed page')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/organizer/events/7/analytics/detailed?startDate=2026-11-01&endDate=2026-11-30&interval=week&timezone=Africa%2FLagos',
    );
  });

  it('updates the URL when the interval control changes and refetches', async () => {
    apiGet.mockResolvedValue({ data: summaryPayload, headers: {} } as never);
    renderWithProviders(
      <Routes>
        <Route path="/organizer/events/:eventId/analytics" element={<SalesAnalyticsDashboardPage />} />
      </Routes>,
      '/organizer/events/7/analytics?startDate=2026-11-01&endDate=2026-11-30&interval=day&timezone=Africa%2FLagos',
    );
    await screen.findByText('Lagos Live — Analytics');

    fireEvent.change(screen.getByLabelText('Interval'), { target: { value: 'month' } });
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('interval=month'),
    );
    await waitFor(() =>
      expect(apiGet).toHaveBeenLastCalledWith('/organizer/events/7/analytics/summary', {
        params: { ...RANGE, interval: 'month' },
      }),
    );
  });

  it('shows an honest empty state and an invalid-params notice', async () => {
    apiGet.mockResolvedValue({
      data: {
        data: { ...summaryPayload.data, totals_by_currency: [], timeline: [], tiers: [] },
      },
      headers: {},
    } as never);
    renderWithProviders(
      <Routes>
        <Route path="/organizer/events/:eventId/analytics" element={<SalesAnalyticsDashboardPage />} />
      </Routes>,
      '/organizer/events/7/analytics?interval=hourly',
    );
    expect(await screen.findByText('No sales yet in this date range.')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('interval "hourly"');
  });

  it('shows access denied with a working retry', async () => {
    apiGet
      .mockRejectedValueOnce({
        response: { status: 403, data: { message: 'You do not own this event.' } },
      })
      .mockResolvedValue({ data: summaryPayload, headers: {} } as never);
    renderWithProviders(
      <Routes>
        <Route path="/organizer/events/:eventId/analytics" element={<SalesAnalyticsDashboardPage />} />
      </Routes>,
      '/organizer/events/7/analytics',
    );
    expect(await screen.findByText(/access denied/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Lagos Live — Analytics')).toBeInTheDocument();
  });

  it('detailed page renders breakdowns and back preserves params', async () => {
    apiGet.mockResolvedValue({
      data: {
        data: {
          ...summaryPayload.data,
          breakdowns: {
            by_status: [{ status: 'paid', orders: 10, gross: 1000, currency: 'NGN' }],
            by_payment_method: [{ method: 'card', orders: 10, gross: 1000, currency: 'NGN' }],
          },
        },
      },
      headers: {},
    } as never);
    renderWithProviders(
      <Routes>
        <Route path="/organizer/events/:eventId/analytics/detailed" element={<DetailedAnalyticsPage />} />
        <Route path="/organizer/events/:eventId/analytics" element={<div>Dashboard page</div>} />
      </Routes>,
      '/organizer/events/7/analytics/detailed?startDate=2026-11-01&endDate=2026-11-30&interval=week&timezone=Africa%2FLagos',
    );
    expect(await screen.findByRole('tab', { name: 'Orders by status' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Orders by status' }));
    expect(screen.getByText('paid')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Orders by payment method' }));
    expect(screen.getByText('card')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export Detailed Report' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('link', { name: /Back to analytics dashboard/ }));
    expect(await screen.findByText('Dashboard page')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/organizer/events/7/analytics?startDate=2026-11-01&endDate=2026-11-30&interval=week&timezone=Africa%2FLagos',
    );
  });

  it('comparison page selects events into the URL and renders totals', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url === '/organizer/events') {
        return Promise.resolve({
          data: { data: [{ id: 7, title: 'Lagos Live' }, { id: 9, title: 'Abuja Nights' }] },
          headers: {},
        } as never);
      }
      return Promise.resolve({
        data: {
          data: {
            range: summaryPayload.data.range,
            events: [
              { event_id: 7, title: 'Lagos Live', totals_by_currency: summaryPayload.data.totals_by_currency },
              { event_id: 9, title: 'Abuja Nights', totals_by_currency: [] },
            ],
          },
        },
        headers: {},
      } as never);
    });
    renderWithProviders(
      <Routes>
        <Route path="/organizer/analytics/compare" element={<AnalyticsComparisonPage />} />
      </Routes>,
      '/organizer/analytics/compare?event_ids=7&startDate=2026-11-01&endDate=2026-11-30&interval=week&timezone=Africa%2FLagos',
    );

    expect(await screen.findByLabelText('Totals for Lagos Live')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Abuja Nights/ }));
    await waitFor(() =>
      expect(screen.getByTestId('location')).toHaveTextContent('event_ids=7%2C9'),
    );
    await waitFor(() =>
      expect(apiGet).toHaveBeenCalledWith('/organizer/analytics/comparison', {
        params: { event_ids: '7,9', ...RANGE },
      }),
    );
    expect(await screen.findByLabelText('Totals for Abuja Nights')).toHaveTextContent(
      'No sales yet in this date range.',
    );
  });
});

describe('standalone analytics redirects', () => {
  it('/analytics/:eventId redirects to the nested route preserving search', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/analytics/:eventId" element={<AnalyticsRedirectPage />} />
        <Route path="/organizer/events/:eventId/analytics" element={<div>Nested dashboard</div>} />
      </Routes>,
      '/analytics/7?startDate=2026-11-01&interval=week',
    );
    expect(await screen.findByText('Nested dashboard')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/organizer/events/7/analytics?startDate=2026-11-01&interval=week',
    );
  });

  it('/analytics redirects to comparison preserving search', async () => {
    renderWithProviders(
      <Routes>
        <Route path="/analytics" element={<AnalyticsRedirectPage />} />
        <Route path="/organizer/analytics/compare" element={<div>Compare page</div>} />
      </Routes>,
      '/analytics?event_ids=7,9&interval=month',
    );
    expect(await screen.findByText('Compare page')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(
      '/organizer/analytics/compare?event_ids=7,9&interval=month',
    );
  });
});

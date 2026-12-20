import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../lib/analytics', () => ({ track: vi.fn() }));

import { api } from '../../../lib/api';
import { track } from '../../../lib/analytics';
import SalesAnalyticsDashboardPage from '../pages/SalesAnalyticsDashboardPage';
import DetailedAnalyticsPage from '../pages/DetailedAnalyticsPage';
import AnalyticsComparisonPage from '../pages/AnalyticsComparisonPage';

const apiGet = vi.mocked(api.get);
const trackMock = vi.mocked(track);

const summary = {
  data: {
    event: { id: 7, title: 'Lagos Live' },
    range: { start_date: '2026-11-01', end_date: '2026-11-30', timezone: 'Africa/Lagos', interval: 'week' },
    totals_by_currency: [
      { currency: 'NGN', gross: 1000, refunds: 0, net: 1000, orders: 10, tickets_sold: 12, tickets_refunded: 0, net_tickets: 12 },
    ],
    timeline: [],
    tiers: [],
    breakdowns: {
      by_status: [{ status: 'paid', orders: 10, gross: 1000, currency: 'NGN' }],
      by_payment_method: [{ method: 'card', orders: 10, gross: 1000, currency: 'NGN' }],
    },
  },
  headers: {},
};

function renderPage(element: React.ReactElement, path: string, routePath: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={routePath} element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('step 254 analytics wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
  });

  it('dashboard: viewed event, live badge, JSON export tracks format', async () => {
    apiGet.mockImplementation((url: string) => {
      if (url.endsWith('/analytics/export')) {
        return Promise.resolve({
          data: new Blob(['{}'], { type: 'application/json' }),
          headers: { 'content-disposition': 'attachment; filename="event-analytics-2026-11-01.json"' },
        } as never);
      }
      return Promise.resolve(summary as never);
    });
    renderPage(
      <SalesAnalyticsDashboardPage />,
      '/organizer/events/7/analytics',
      '/organizer/events/:eventId/analytics',
    );
    expect(await screen.findByText('Live')).toBeInTheDocument();
    expect(trackMock).toHaveBeenCalledWith('Analytics Dashboard Viewed', { event_id: '7' });

    fireEvent.click(screen.getByRole('button', { name: 'JSON' }));
    await waitFor(() =>
      expect(trackMock).toHaveBeenCalledWith('Analytics Report Exported', {
        event_id: '7',
        format: 'json',
      }),
    );
    expect(apiGet).toHaveBeenCalledWith(
      '/organizer/events/7/analytics/export',
      expect.objectContaining({
        params: expect.objectContaining({ format: 'json' }),
        responseType: 'blob',
      }),
    );
  });

  it('dashboard: changing date range tracks Analytics Filtered', async () => {
    apiGet.mockResolvedValue(summary as never);
    renderPage(
      <SalesAnalyticsDashboardPage />,
      '/organizer/events/7/analytics?startDate=2026-11-01&endDate=2026-11-30',
      '/organizer/events/:eventId/analytics',
    );
    await screen.findByText('Live');
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-11-05' } });
    expect(trackMock).toHaveBeenCalledWith(
      'Analytics Filtered',
      expect.objectContaining({ event_id: '7', startDate: '2026-11-05' }),
    );
  });

  it('detailed: viewed + tab switched + current-tab CSV export', async () => {
    apiGet.mockResolvedValue(summary as never);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPage(
      <DetailedAnalyticsPage />,
      '/organizer/events/7/analytics/detailed',
      '/organizer/events/:eventId/analytics/detailed',
    );
    await screen.findByRole('tab', { name: 'Orders by status' });
    expect(trackMock).toHaveBeenCalledWith('Analytics Detailed Viewed', { event_id: '7' });

    fireEvent.click(screen.getByRole('tab', { name: 'Orders by status' }));
    expect(trackMock).toHaveBeenCalledWith('Analytics Tab Switched', {
      event_id: '7',
      tab: 'status',
    });
    expect(await screen.findByText('paid')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Export Detailed Report' }));
    await waitFor(() =>
      expect(trackMock).toHaveBeenCalledWith('Analytics Report Exported', {
        event_id: '7',
        format: 'csv',
      }),
    );
    expect(clickSpy).toHaveBeenCalled();
    clickSpy.mockRestore();
  });

  it('comparison: viewed event', async () => {
    apiGet.mockResolvedValue({ data: { data: [] }, headers: {} } as never);
    renderPage(
      <AnalyticsComparisonPage />,
      '/organizer/analytics/compare',
      '/organizer/analytics/compare',
    );
    await screen.findByText('Compare Events');
    expect(trackMock).toHaveBeenCalledWith('Analytics Comparison Viewed', {});
  });
});

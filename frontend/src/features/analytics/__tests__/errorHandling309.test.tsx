import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ get: vi.fn(), showToast: vi.fn(), showToastWithAction: vi.fn() }));
vi.mock('../../../lib/api', () => ({
  api: { get: mocks.get },
  showToast: mocks.showToast,
  showToastWithAction: mocks.showToastWithAction,
}));

import SalesAnalyticsDashboardPage from '../pages/SalesAnalyticsDashboardPage';
import DetailedAnalyticsPage from '../pages/DetailedAnalyticsPage';
import AnalyticsComparisonPage from '../pages/AnalyticsComparisonPage';

const SUMMARY = {
  data: {
    event: { id: 7, title: 'Lagos Live' },
    totals_by_currency: [{
      currency: 'NGN', gross: 1000, refunds: 0, net: 1000, orders: 10,
      tickets_sold: 12, tickets_refunded: 0, net_tickets: 12,
    }],
    timeline: [{
      bucket: '2026-11-02', currency: 'NGN', gross: 1000, refunds: 0, net: 1000,
      tickets_sold: 12, net_tickets: 12,
    }],
    tiers: [{
      tier_id: 3, name: 'General Admission', currency: 'NGN', gross: 1000,
      refunds: 0, net: 1000, tickets_sold: 12, tickets_refunded: 0, net_tickets: 12,
    }],
  },
};
const err = (status: number, data: any = {}) => ({ response: { status, data } });

function renderPage(ui: React.ReactElement, entry: string) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/organizer/events/:eventId/analytics" element={ui} />
          <Route path="/organizer/events/:eventId/analytics/detailed" element={ui} />
          <Route path="/organizer/analytics/compare" element={ui} />
          <Route path="/login" element={<div>Login page</div>} />
          <Route path="/organizer/events" element={<div>Events list page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const toastText = () => [...mocks.showToast.mock.calls, ...mocks.showToastWithAction.mock.calls]
  .map((c) => `${c[0]} ${c[1]}`).join(' | ');

describe('PRD 309 analytics error handling', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('initial network failure: full-screen Failed to load analytics with Retry, no partial data', async () => {
    // PRD 225: network failures retry 3x with backoff before the
    // error state surfaces; exhaust retries, then Retry succeeds.
    mocks.get.mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValue({ data: SUMMARY, headers: {} });
    renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect((await screen.findAllByText(/failed to load analytics/i, {}, { timeout: 12000 })).length).toBeGreaterThan(0);
    expect(screen.queryByText(/general admission/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText(/lagos live — analytics/i)).toBeInTheDocument();
  });

  it('500 shows Something went wrong without raw server text', async () => {
    mocks.get.mockRejectedValue(err(500, { message: 'SQLSTATE boom' }));
    renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect((await screen.findAllByText(/something went wrong/i, {}, { timeout: 12000 })).length).toBeGreaterThan(0);
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
  });

  it('403 shows Access Denied for organizers only, with Back; 404 links to events list', async () => {
    mocks.get.mockRejectedValue(err(403, { message: 'raw forbidden' }));
    const { unmount } = renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect((await screen.findAllByText(/access denied — only event organizers can view analytics/i)).length)
      .toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /back/i })).toBeInTheDocument();
    unmount();
    mocks.get.mockRejectedValue(err(404));
    renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect((await screen.findAllByText(/event not found/i)).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /back to events/i }))
      .toHaveAttribute('href', '/organizer/events');
  });

  it('401 toasts session expired and redirects to login after 2 seconds', async () => {
    vi.useFakeTimers();
    try {
      mocks.get.mockRejectedValue(err(401));
      renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
      await act(async () => { await vi.advanceTimersByTimeAsync(50); });
      expect(toastText()).toMatch(/session expired/i);
      expect(screen.queryByText('Login page')).not.toBeInTheDocument();
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
      expect(screen.getByText('Login page')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('refresh failure keeps metrics on screen and toasts Data refresh failed', async () => {
    mocks.get.mockResolvedValueOnce({ data: SUMMARY, headers: {} })
      .mockRejectedValue(new Error('Network Error'));
    renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect(await screen.findByText(/general admission/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));
    await waitFor(() => expect(toastText()).toMatch(/data refresh failed/i), { timeout: 12000 });
    expect(screen.getByText(/general admission/i)).toBeInTheDocument();
  });

  it('429 on refresh toasts wait message and disables Refresh', async () => {
    mocks.get.mockResolvedValueOnce({ data: SUMMARY, headers: {} })
      .mockRejectedValue(err(429));
    renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect(await screen.findByText(/general admission/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));
    await waitFor(() => expect(toastText()).toMatch(/too many requests, please wait a moment/i), { timeout: 12000 });
    expect(screen.getByRole('button', { name: /^refresh$/i })).toBeDisabled();
    expect(screen.getByText(/general admission/i)).toBeInTheDocument();
  });

  it('future date range says No data available for future dates', async () => {
    mocks.get.mockResolvedValue({ data: SUMMARY, headers: {} });
    renderPage(<SalesAnalyticsDashboardPage />,
      '/organizer/events/7/analytics?startDate=2999-01-01&endDate=2999-01-31');
    expect(await screen.findByText(/no data available for future dates/i)).toBeInTheDocument();
  });

  it('export failure toasts Failed to export report; success toasts filename', async () => {
    mocks.get.mockImplementation((url: string) => (url.includes('/export')
      ? Promise.reject(new Error('Network Error'))
      : Promise.resolve({ data: SUMMARY, headers: {} })));
    const { unmount } = renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect(await screen.findByText(/general admission/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^csv$/i }));
    await waitFor(() => expect(toastText()).toMatch(/failed to export report, please try again/i));
    unmount();

    mocks.get.mockImplementation((url: string) => (url.includes('/export')
      ? Promise.resolve({
          data: new Blob(['a,b'], { type: 'text/csv' }),
          headers: { 'content-disposition': 'attachment; filename="lagos-live.csv"' },
        })
      : Promise.resolve({ data: SUMMARY, headers: {} })));
    // downloadCsvFile uses URL.createObjectURL + anchor click.
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect(await screen.findByText(/general admission/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^csv$/i }));
    await waitFor(() => expect(toastText()).toMatch(/report exported successfully.*lagos-live\.csv/i));
  });

  it('detailed: empty breakdown tab shows its empty message, other tabs unaffected', async () => {
    mocks.get.mockResolvedValue({
      data: { data: { ...SUMMARY.data, breakdowns: { by_status: [], by_payment_method: [] } } },
      headers: {},
    });
    renderPage(<DetailedAnalyticsPage />, '/organizer/events/7/analytics/detailed');
    expect(await screen.findByText(/general admission/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /orders by status/i }));
    expect(await screen.findByText(/no transaction data available/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /overview/i }));
    expect(await screen.findByText(/general admission/i)).toBeInTheDocument();
  });

  it('comparison: event list failure, single event, and no events messages', async () => {
    mocks.get.mockRejectedValue(new Error('Network Error'));
    const { unmount } = renderPage(<AnalyticsComparisonPage />, '/organizer/analytics/compare');
    expect(await screen.findByText(/failed to load events/i, {}, { timeout: 12000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    unmount();

    mocks.get.mockResolvedValue({
      data: { data: [{ id: 7, title: 'Lagos Live' }] }, headers: {},
    });
    const second = renderPage(<AnalyticsComparisonPage />, '/organizer/analytics/compare');
    expect(await screen.findByText(/create more events to compare performance/i)).toBeInTheDocument();
    second.unmount();

    mocks.get.mockResolvedValue({ data: { data: [] }, headers: {} });
    renderPage(<AnalyticsComparisonPage />, '/organizer/analytics/compare');
    expect(await screen.findByText(/no events found/i)).toBeInTheDocument();
  });

  it('comparison data failure shows Failed to load comparison with Retry', async () => {
    mocks.get.mockImplementation((url: string) => (url.includes('comparison')
      ? Promise.reject(new Error('Network Error'))
      : Promise.resolve({
          data: { data: [{ id: 7, title: 'Lagos Live' }, { id: 9, title: 'Abuja Fest' }] },
          headers: {},
        })));
    renderPage(<AnalyticsComparisonPage />, '/organizer/analytics/compare?event_ids=7,9');
    expect(await screen.findByText(/failed to load comparison/i, {}, { timeout: 12000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('tier filter with no match shows Tier not found and can reset', async () => {
    mocks.get.mockResolvedValue({ data: SUMMARY, headers: {} });
    renderPage(<SalesAnalyticsDashboardPage />, '/organizer/events/7/analytics');
    expect(await screen.findByText(/general admission/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/filter tiers/i), { target: { value: 'vip-nope' } });
    expect(await screen.findByText(/tier not found/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /reset filter/i }));
    expect(await screen.findByText(/general admission/i)).toBeInTheDocument();
  });
});

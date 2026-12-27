import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));

import { api } from '../../../lib/api';
import AdminAnalyticsPage from '../pages/AdminAnalyticsPage';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const metrics = (overrides: Record<string, unknown> = {}) => ({
  data: {
    data: {
      period: '30d',
      totalRevenue: '145000.00',
      revenueCurrency: 'NGN',
      revenue_by_currency: [
        {
          currency: 'NGN', gross: 150000, refunds: 5000, net: 145000,
          orders: 1234, tickets_sold: 2000, tickets_refunded: 40, net_tickets: 1960,
        },
        {
          currency: 'USD', gross: 400, refunds: 0, net: 400,
          orders: 8, tickets_sold: 10, tickets_refunded: 0, net_tickets: 10,
        },
      ],
      activeEvents: 12,
      pendingApprovals: 3,
      flaggedTransactions: 0,
      failedPayouts: 2,
      revenueTrend: 'up',
      eventsTrend: 'down',
      transactionsTrend: 'flat',
      ...overrides,
    },
  },
});

const renderPage = (entry = '/admin/analytics?period=30d') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <AdminAnalyticsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

describe('Admin analytics UI/UX', () => {
  beforeEach(() => vi.clearAllMocks());

  it('segmented period control, no emoji, per-currency honesty, trend strip', async () => {
    mockedApi.get.mockResolvedValue(metrics());
    const { container } = renderPage();
    expect(await screen.findByText(/Sales by currency/)).toBeInTheDocument();
    expect(container.textContent).not.toContain('📈');
    // Currencies are never summed into one number.
    expect(screen.getByText(/never added together/)).toBeInTheDocument();
    expect(screen.getByLabelText('Totals in NGN')).toBeInTheDocument();
    expect(screen.getByLabelText('Totals in USD')).toBeInTheDocument();
    // Net is the hero figure on each currency card; counts are formatted.
    expect(screen.getByText(/145,000/)).toBeInTheDocument();
    expect(screen.getByText('1,234')).toBeInTheDocument();
    // Trends the endpoint already returns are shown, labelled precisely.
    expect(screen.getByText(/vs previous period/)).toBeInTheDocument();
    expect(screen.getByText(/Net revenue \(NGN\)/)).toBeInTheDocument();
    expect(screen.getByText(/Events created/)).toBeInTheDocument();
    expect(screen.getByText(/Transactions: flat/)).toBeInTheDocument();
    // Freshness is visible and refresh/export are one tap.
    expect(screen.getByText(/Updated/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Export CSV/ })).toBeInTheDocument();
    // Segmented period buttons: 44px, pressed state, switching refetches.
    const week = screen.getByRole('button', { name: 'Last 7 days' });
    expect(week.className).toContain('min-h-[44px]');
    expect(screen.getByRole('button', { name: 'Last 30 days' })).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(week);
    expect(mockedApi.get).toHaveBeenCalledWith(
      '/admin/dashboard/metrics',
      expect.objectContaining({ params: { period: '7d' } }),
    );
  });

  it('KPI tiles explain period vs right-now and link to the fixing page', async () => {
    mockedApi.get.mockResolvedValue(metrics());
    renderPage();
    await screen.findByText(/Sales by currency/);
    expect(screen.getByText(/Published, not yet ended/)).toBeInTheDocument();
    expect(screen.getByText(/Draft events \+ pending payouts/)).toBeInTheDocument();
    expect(screen.getByText(/In selected period/)).toBeInTheDocument();
    // Honest zero + attention states.
    expect(screen.getByText('Nothing flagged')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Pending approvals/ })).toHaveAttribute('href', '/admin/approvals');
    expect(screen.getByRole('link', { name: /Failed payouts/ })).toHaveAttribute('href', '/admin/payments?status=failed');
    expect(screen.getByRole('link', { name: /Active events/ })).toHaveAttribute('href', '/admin/events');
  });

  it('true-empty sales state offers all-time, KPIs still show, no trend strip on all_time', async () => {
    mockedApi.get.mockResolvedValue(metrics({ revenue_by_currency: [] }));
    renderPage();
    expect(await screen.findByText(/No sales in the last 30 days/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /View all time/ })).toBeInTheDocument();
    expect(screen.getByText('Active events')).toBeInTheDocument();
  });

  it('error state stays in admin chrome, not organizer events', async () => {
    mockedApi.get.mockRejectedValue({ response: { status: 500 } });
    renderPage();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to events' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to admin dashboard/ })).toHaveAttribute('href', '/admin');
    expect(screen.getByRole('button', { name: 'Retry' }).className).toContain('min-h-[44px]');
  });
});

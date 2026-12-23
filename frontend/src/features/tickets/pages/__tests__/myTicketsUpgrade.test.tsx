import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({}),
  Link: ({ to, children, ...props }: any) => (
    <a href={typeof to === 'string' ? to : '#'} {...props}>{children}</a>
  ),
}));
vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-ignore -- JS module without declarations
import UserTicketsDashboardPage from '../UserTicketsDashboardPage';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn>; post: ReturnType<typeof vi.fn> };
const future = new Date(Date.now() + 7 * 86400000).toISOString();
const later = new Date(Date.now() + 21 * 86400000).toISOString();
const past = new Date(Date.now() - 7 * 86400000).toISOString();

const wrap = (ui: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

const ticket = (over: Record<string, unknown> = {}) => ({
  id: 't1', ticket_id: 'TKT-1', status: 'active', tier_name: 'VIP',
  tier_price: 5000, tier_currency: 'NGN',
  event_id: 1, event_name: 'Lagos Live', event_start: future,
  event_venue: 'Eko Hall', event_image: 'https://example.test/banner.jpg',
  qr_code_data: 'signed-payload-1', refund_eligible: false,
  ...over,
});

function mockApi(
  tickets: unknown[],
  overview = { totalTickets: 3, upcomingTickets: 2, pastTickets: 1 },
  prefs: Record<string, unknown> = {},
) {
  mockedApi.get.mockImplementation((url: string) => {
    if (url === '/users/me/dashboard-overview') return Promise.resolve({ data: { data: overview } });
    if (url === '/users/me/dashboard-preferences') return Promise.resolve({ data: { data: prefs } });
    return Promise.resolve({
      data: { data: tickets, meta: { current_page: 1, last_page: 1, total: tickets.length, per_page: 20 } },
    });
  });
}

describe('My Tickets upgrade', () => {
  beforeEach(() => vi.clearAllMocks());

  it('hero shows real overview stats, next-up featured once, image card, no transfer', async () => {
    mockApi([
      ticket(),
      ticket({ id: 't2', ticket_id: 'TKT-2', event_id: 2, event_name: 'Abuja Fest', event_start: later, event_image: null }),
      ticket({ id: 't3', ticket_id: 'TKT-3', event_id: 3, event_name: 'Old Show', event_start: past, event_end: past }),
    ]);
    const { container } = wrap(<UserTicketsDashboardPage />);

    expect(await screen.findByRole('heading', { name: 'My Tickets' })).toBeInTheDocument();
    expect(await screen.findByText('Next up')).toBeInTheDocument();
    // Stats from overview contract, not loaded-list invention.
    expect(screen.getByText('Total')).toBeInTheDocument();
    expect(screen.getAllByText('Upcoming').length).toBeGreaterThanOrEqual(2); // stat + filter tab
    expect(screen.getAllByText('Past').length).toBeGreaterThanOrEqual(2);
    // Next-up ticket featured exactly once (removed from grid).
    expect(screen.getAllByText('Lagos Live')).toHaveLength(1);
    expect(screen.getByText(/Code: TKT-1/)).toBeInTheDocument();
    expect(screen.getAllByText('QR ready').length).toBeGreaterThan(0);
    // Event image header from API payload.    expect(container.querySelector('img[src="https://example.test/banner.jpg"]')).not.toBeNull();
    // Existing actions only: download exists, transfer does not.
    expect(screen.getAllByRole('button', { name: /Download PDF/i }).length).toBeGreaterThan(0);
    expect(screen.queryByText(/transfer/i)).not.toBeInTheDocument();
    // Controls preserved.
    expect(screen.getByPlaceholderText(/Search by event/i)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Upcoming' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Date range/i)).toBeInTheDocument();
    expect(screen.getByText(/Look up by code/i)).toBeInTheDocument();
    // Offline panel still present (compact strip below tickets).
    expect(screen.getByLabelText('Offline tickets')).toBeInTheDocument();
  });

  it('empty state keeps benefit copy and both actions, stats zero', async () => {
    mockApi([], { totalTickets: 0, upcomingTickets: 0, pastTickets: 0 });
    wrap(<UserTicketsDashboardPage />);
    expect(await screen.findByText('You have no tickets yet')).toBeInTheDocument();
    expect(screen.getByText(/QR-ready and available offline/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Browse Events/i })).toHaveAttribute('href', '/events');
    expect(screen.getByRole('link', { name: /Check Existing Ticket/i }))
      .toHaveAttribute('href', '/my-tickets/status');
    expect(screen.queryByText('Next up')).not.toBeInTheDocument();
  });

  it('true-empty with default 30-day preference shows Browse/Check, not filtered variant', async () => {
    mockApi(
      [],
      { totalTickets: 0, upcomingTickets: 0, pastTickets: 0 },
      { defaultDateRange: '30days' },
    );
    wrap(<UserTicketsDashboardPage />);
    expect(await screen.findByText('You have no tickets yet')).toBeInTheDocument();
    expect(screen.getByLabelText(/Date range/i)).toHaveValue('30days');
    expect(screen.getByRole('link', { name: /Browse Events/i })).toHaveAttribute('href', '/events');
    expect(screen.getByRole('link', { name: /Check Existing Ticket/i }))
      .toHaveAttribute('href', '/my-tickets/status');
    expect(screen.queryByText('No matching tickets')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Clear search/i })).not.toBeInTheDocument();
  });

  it('filtered-empty (has tickets, date range excludes them) keeps Clear variant', async () => {
    mockApi(
      [],
      { totalTickets: 3, upcomingTickets: 2, pastTickets: 1 },
      { defaultDateRange: '30days' },
    );
    wrap(<UserTicketsDashboardPage />);
    expect(await screen.findByText('No matching tickets')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Clear search/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Browse Events/i })).not.toBeInTheDocument();
    expect(screen.queryByText('You have no tickets yet')).not.toBeInTheDocument();
  });
});

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.fn();
const apiPost = vi.fn();
const apiPatch = vi.fn();
vi.mock('../../../lib/api', () => ({
  api: {
    get: (...a: unknown[]) => apiGet(...a),
    post: (...a: unknown[]) => apiPost(...a),
    patch: (...a: unknown[]) => apiPatch(...a),
    delete: vi.fn(),
  },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 42, name: 'Kelechi', roles: ['attendee'] }, logout: vi.fn() }),
}));

// @ts-ignore plain JSX with named export
import UserDashboardPage, { normalizeOverview } from '../pages/UserDashboardPage';
// @ts-expect-error plain JSX
import UpcomingEvents from '../components/dashboard/UpcomingEvents';
import ActivityFeed from '../components/ActivityFeed';
import RecommendationsCarousel from '../components/RecommendationsCarousel';
// @ts-expect-error plain JSX
import TicketStatusPage from '../../ticket-delivery/pages/TicketStatusPage';
// @ts-expect-error plain JSX
import DeliveryStatusPage from '../../ticket-delivery/pages/DeliveryStatusPage';
// @ts-expect-error plain JSX
import OfflineTicketsPage from '../../offline/pages/OfflineTicketsPage';

const overview = {
  totalTickets: 7, upcomingTickets: 3, upcomingEventsCount: 3,
  totalSpent: 1000, currency: 'NGN',
  upcoming_events: [{ id: 1, title: 'Lagos Live', starts_at: '2027-01-15T19:00:00+01:00', ends_at: '2027-01-15T23:00:00+01:00', venue_name: 'Eko', ticket_count: 2 }],
  recentActivity: [{ id: 9, event_name: 'Lagos Live', ticket_id: 'TCK-9', status: 'valid', tier_name: 'VIP', delivery_status: 'pending', purchased_at: '2026-12-01 10:00:00' }],
  recommendations: [{ id: 2, title: 'Abuja Fest', startDatetime: '2027-02-01T10:00:00+01:00', venue_name: 'ICC' }],
};

function renderDashboard() {
  apiGet.mockImplementation((url: string) => Promise.resolve(
    url?.endsWith('/dashboard-preferences')
      ? { data: { data: { showRecommendations: true, showActivityFeed: true, autoRefreshEnabled: false } } }
      : { data: { data: overview } },
  ));
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><UserDashboardPage /></MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('attendee slice A audit 2026-12-30', () => {
  beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); });

  it('dismissed welcome banner stays dismissed across remounts (per user)', async () => {
    const first = renderDashboard();
    const dismiss = await screen.findByRole('button', { name: /dismiss welcome banner/i }, { timeout: 5000 });
    fireEvent.click(dismiss);
    expect(screen.queryByRole('button', { name: /dismiss welcome banner/i })).not.toBeInTheDocument();
    first.unmount();
    renderDashboard();
    await screen.findByText(/next upcoming event/i);
    expect(screen.queryByRole('button', { name: /dismiss welcome banner/i })).not.toBeInTheDocument();
  });

  it('normalizeOverview accepts camelCase recommendation dates (no false Date TBA)', () => {
    const out = normalizeOverview({ data: overview });
    expect(out.recommendations[0].startDatetime).toBe('2027-02-01T10:00:00+01:00');
    render(<MemoryRouter><RecommendationsCarousel events={out.recommendations as never} /></MemoryRouter>);
    expect(screen.queryByText(/Date TBA/)).not.toBeInTheDocument();
  });

  it('recommendations with an unparseable date read Date TBA, never Invalid Date', () => {
    render(<MemoryRouter><RecommendationsCarousel events={[{ id: 3, title: 'Mystery', startDatetime: 'not-a-date' }]} /></MemoryRouter>);
    expect(screen.getByText(/Date TBA/)).toBeInTheDocument();
    expect(screen.queryByText(/Invalid Date/)).not.toBeInTheDocument();
  });

  it('summary vs lists: capped upcoming/recent lists say showing X of Y', () => {
    render(
      <MemoryRouter>
        <UpcomingEvents events={[{ id: 1, title: 'A', start_datetime: '2027-01-15T19:00:00+01:00' }]} totalCount={3} />
        <ActivityFeed items={[{ id: 9, eventTitle: 'A', deliveryStatus: 'pending' }]} totalCount={7} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/Showing 1 of 3 upcoming events/)).toBeInTheDocument();
    expect(screen.getByText(/Showing 1 most recent of 7 tickets/)).toBeInTheDocument();
    // Delivery state is labelled as delivery, not a bare 'Pending'
    // sitting next to a valid ticket status.
    expect(screen.getByText('Delivery: pending')).toBeInTheDocument();
  });

  it('valid ticket with no delivery attempt is not "Delivery pending"', async () => {
    apiGet.mockResolvedValue({ data: {
      id: 9, code: 'TCK-9', status: 'valid', event_name: 'Lagos Live',
      qr_code_data: 'signed', events: [],
      deliveryStatus: {
        email: { sent: false, status: null, recipient: null, timestamp: null },
        sms: { sent: false, status: null, recipient: null, timestamp: null },
        dashboard: { sent: false, status: null, recipient: null, timestamp: null },
      },
    } });
    render(<MemoryRouter><TicketStatusPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: 'TCK-9' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));
    expect(await screen.findByText('Delivery not sent yet')).toBeInTheDocument();
    expect(screen.queryByText('Delivery pending')).not.toBeInTheDocument();
    expect(screen.getAllByText('Not sent yet')).toHaveLength(3);
  });

  it('queued delivery attempt still reads Delivery pending', async () => {
    apiGet.mockResolvedValue({ data: {
      id: 9, code: 'TCK-9', status: 'valid', event_name: 'Lagos Live',
      qr_code_data: 'signed',
      events: [{ id: 1, channel: 'email', status: 'pending' }],
      deliveryStatus: { email: { sent: false, status: 'pending' } },
    } });
    render(<MemoryRouter><TicketStatusPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: 'TCK-9' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));
    expect(await screen.findByText('Delivery pending')).toBeInTheDocument();
  });

  it('delivery page error offers Retry and retry refetches', async () => {
    apiGet.mockRejectedValueOnce({ response: { status: 500 } });
    apiGet.mockResolvedValue({ data: {
      id: 9, code: 'TCK-9', events: [],
      deliveryStatus: { email: { sent: false, status: null } },
    } });
    render(
      <MemoryRouter initialEntries={['/my-tickets/TCK-9/delivery']}>
        <Routes><Route path="/my-tickets/:ticketId/delivery" element={<DeliveryStatusPage />} /></Routes>
      </MemoryRouter>,
    );
    const retry = await screen.findByRole('button', { name: /retry/i });
    fireEvent.click(retry);
    expect(await screen.findByText(/Delivery Channels/)).toBeInTheDocument();
    expect(screen.getAllByText('Not sent yet').length).toBeGreaterThan(0);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
  });

  it('offline page while online states the cached count honestly (0)', async () => {
    render(<MemoryRouter><OfflineTicketsPage /></MemoryRouter>);
    expect(await screen.findByText(/0 tickets cached on this device yet/)).toBeInTheDocument();
  });
});

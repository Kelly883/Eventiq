import React from 'react';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const apiGet = vi.hoisted(() => vi.fn());
const apiPost = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({
  api: { get: (...a: unknown[]) => apiGet(...a), post: (...a: unknown[]) => apiPost(...a), patch: vi.fn() },
  showToast: vi.fn(),
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/toast', () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() } }));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { name: 'Ada Attendee', email: 'ada@example.com', roles: [{ name: 'attendee' }] }, logout: vi.fn() }),
}));

// @ts-ignore JSX pages
import UserDashboardPage from '../pages/UserDashboardPage';
// @ts-ignore JSX page
import UserTicketsDashboardPage from '../../tickets/pages/UserTicketsDashboardPage';
// @ts-ignore JSX page
import TicketDetailPage from '../../tickets/pages/TicketDetailPage';
import { pageErrorMessage } from '../../../lib/pageError';

const err = (status: number, message = 'raw server text') => ({ response: { status, data: { message } } });
const wrap = (ui: React.ReactElement, entry: string, path: string) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path={path} element={ui} />
          <Route path="/login" element={<div>Login page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const OVERVIEW = { data: { totalTickets: 4, upcomingTickets: 2, pastTickets: 2, checkedIn: 1, upcomingEventsCount: 2, pastEventsCount: 3, totalSpent: 25000, currency: 'NGN', recommendations: [], upcoming_events: [{ id: 11, title: 'Lagos Live', start_datetime: '2027-01-15T19:00:00Z', venue_name: 'Eko Hall' }], recentActivity: [] } };
const ticketRow = (id: number) => ({ id, code: `TKT-${id}`, status: 'active', event_name: 'Lagos Live', event_date: '2027-01-15T19:00:00Z', tier_name: 'GA', qr_code_data: 'signed' });
const ticketsPage = (rows: unknown[], last = 1) => ({ data: { data: rows, meta: { current_page: 1, last_page: last, total: rows.length } } });

describe('PRD 314 dashboard/ticket error handling', () => {
  beforeEach(() => { vi.clearAllMocks(); });

  it('pageErrorMessage maps timeout/429/400/403/500 friendly', () => {
    expect(pageErrorMessage({ code: 'ECONNABORTED', message: 'timeout' }, 'fb')).toMatch(/connection timeout\. check your internet/i);
    expect(pageErrorMessage(err(429), 'fb')).toMatch(/too many requests\. please wait a moment/i);
    expect(pageErrorMessage(err(400, 'Invalid filter value'), 'fb')).toMatch(/invalid filter value/i);
    expect(pageErrorMessage(err(403), 'fb')).toMatch(/access denied/i);
    expect(pageErrorMessage(err(500, 'SQLSTATE'), 'fb')).toMatch(/something went wrong/i);
    expect(pageErrorMessage(new Error('Network Error'), 'No internet connection. Check your WiFi.')).toMatch(/no internet/i);
  });

  it('dashboard initial failure: full error + Retry, no raw text', async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes('preferences') ? Promise.resolve({ data: { data: {} } }) : Promise.reject(err(500, 'SQLSTATE')));
    wrap(<UserDashboardPage />, '/dashboard', '/dashboard');
    expect((await screen.findAllByText(/couldn't load your dashboard|something went wrong/i)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry|try again/i })).toBeInTheDocument();
  });

  it('dashboard refresh failure keeps metrics and notifies', async () => {
    let fail = false;
    apiGet.mockImplementation((url: string) =>
      url.includes('preferences') ? Promise.resolve({ data: { data: {} } })
        : fail ? Promise.reject(new Error('Network Error')) : Promise.resolve(OVERVIEW));
    wrap(<UserDashboardPage />, '/dashboard', '/dashboard');
    expect((await screen.findAllByText(/Lagos Live/)).length).toBeGreaterThan(0);
    fail = true;
    fireEvent.click(screen.getByRole('button', { name: /^refresh$/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.getAllByText(/Lagos Live/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/couldn't load your dashboard/i)).not.toBeInTheDocument();
  });

  it('dashboard 401 toasts Session expired and redirects to login after delay; 403 Access Denied + back', async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes('preferences') ? Promise.resolve({ data: { data: {} } }) : Promise.reject(err(401)));
    const { unmount } = wrap(<UserDashboardPage />, '/dashboard', '/dashboard');
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/session expired/i)));
    expect(await screen.findByText('Login page', {}, { timeout: 4000 })).toBeInTheDocument();
    unmount();
    apiGet.mockImplementation((url: string) =>
      url.includes('preferences') ? Promise.resolve({ data: { data: {} } }) : Promise.reject(err(403)));
    wrap(<UserDashboardPage />, '/dashboard', '/dashboard');
    expect(await screen.findByText(/access denied/i)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /back|home|events/i }).length).toBeGreaterThan(0);
  });

  it('tickets: initial 500 banner+Retry; 401 redirects; empty says You have no tickets yet', async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes('preferences') ? Promise.resolve({ data: { data: {} } }) : Promise.reject(err(500, 'SQLSTATE')));
    const first = wrap(<UserTicketsDashboardPage />, '/my-tickets', '/my-tickets');
    expect(await screen.findByText(/something went wrong/i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /retry|try again/i })).toBeInTheDocument();
    first.unmount();
    apiGet.mockImplementation((url: string) =>
      url.includes('preferences') ? Promise.resolve({ data: { data: {} } }) : Promise.reject(err(401)));
    const second = wrap(<UserTicketsDashboardPage />, '/my-tickets', '/my-tickets');
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/sign in to view your tickets/i));
    second.unmount();
    apiGet.mockImplementation((url: string) =>
      url.includes('preferences') ? Promise.resolve({ data: { data: {} } }) : Promise.resolve(ticketsPage([])));
    wrap(<UserTicketsDashboardPage />, '/my-tickets', '/my-tickets');
    expect(await screen.findByText(/you have no tickets yet/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /browse events/i })).toBeInTheDocument();
  });

  it('tickets: filter failure reverts filter, keeps tickets, notifies', async () => {
    apiGet.mockImplementation((url: string, opts: any) => {
      if (url.includes('preferences')) return Promise.resolve({ data: { data: {} } });
      if (opts?.params?.filter) return Promise.reject(new Error('Network Error'));
      return Promise.resolve(ticketsPage([ticketRow(1)]));
    });
    wrap(<UserTicketsDashboardPage />, '/my-tickets', '/my-tickets');
    expect((await screen.findAllByText(/Lagos Live/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab', { name: /upcoming/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('tab', { name: /all tickets/i })).toHaveAttribute('aria-selected', 'true'));
    expect(screen.getAllByText(/Lagos Live/).length).toBeGreaterThan(0);
  });

  it('tickets: load-more failure keeps loaded tickets and notifies', async () => {
    apiGet.mockImplementation((url: string, opts: any) => {
      if (url.includes('preferences')) return Promise.resolve({ data: { data: {} } });
      if (opts?.params?.page === 2) return Promise.reject(new Error('Network Error'));
      return Promise.resolve(ticketsPage([ticketRow(1)], 2));
    });
    wrap(<UserTicketsDashboardPage />, '/my-tickets', '/my-tickets');
    expect((await screen.findAllByText(/Lagos Live/)).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: /load more/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.getAllByText(/Lagos Live/).length).toBeGreaterThan(0);
  });

  it('ticket detail: 404/403/500 states with recovery; 401 redirects', async () => {
    apiGet.mockRejectedValue(err(404));
    const first = wrap(<TicketDetailPage />, '/my-tickets/9', '/my-tickets/:ticketId');
    expect((await screen.findAllByText(/ticket not found/i)).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: /back to my tickets/i })).toHaveAttribute('href', '/my-tickets');
    first.unmount();
    apiGet.mockRejectedValue(err(500, 'SQLSTATE'));
    const second = wrap(<TicketDetailPage />, '/my-tickets/9', '/my-tickets/:ticketId');
    expect((await screen.findAllByText(/something went wrong/i)).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    second.unmount();
    apiGet.mockRejectedValue(err(401));
    wrap(<TicketDetailPage />, '/my-tickets/9', '/my-tickets/:ticketId');
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('ticket detail: resend failure shows Failed to resend with retry option', async () => {
    apiGet.mockImplementation((url: string) =>
      url.includes('delivery-status')
        ? Promise.resolve({ data: { data: { delivery_status: 'failed', delivery_method: 'email', recipient_email: 'a@example.com' } } })
        : Promise.resolve({ data: ticketRow(9) }));
    apiPost.mockRejectedValue(err(500, 'SQLSTATE'));
    wrap(<TicketDetailPage />, '/my-tickets/9', '/my-tickets/:ticketId');
    expect((await screen.findAllByText(/Lagos Live/)).length).toBeGreaterThan(0);
    fireEvent.click(await screen.findByRole('button', { name: /resend ticket/i }));
    expect(await screen.findByText(/failed to resend\. try again\./i)).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /resend ticket|retry/i })).toBeInTheDocument();
  });
});

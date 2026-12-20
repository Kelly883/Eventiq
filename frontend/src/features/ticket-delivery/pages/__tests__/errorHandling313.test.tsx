import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const apiGet = vi.hoisted(() => vi.fn());
const apiPost = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api', () => ({
  api: { get: (...a: unknown[]) => apiGet(...a), post: (...a: unknown[]) => apiPost(...a) },
  showToast: vi.fn(),
}));

// @ts-ignore JS pages
import TicketStatusPage from '../TicketStatusPage';
// @ts-ignore JS page
import AdminDeliveryDashboardPage from '../AdminDeliveryDashboardPage';
// @ts-ignore JS util (PRD 313)
import { resendErrorMessage, deliveryLoadErrorMessage } from '../../utils/deliveryErrors';
import { extractErrorMessage } from '../../../settings/services/accountApi';

const wrap = (ui: React.ReactElement, entry = '/my-tickets/9/status') => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path="/my-tickets/:ticketId/status" element={ui} />
          <Route path="/admin/delivery" element={ui} />
          <Route path="/login" element={<div>Login page</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};
const ticketPayload = {
  id: 9, code: 'TKT-9', status: 'active', tier_name: 'VIP', event_name: 'Lagos Live',
  attendee_name: 'Amina Yusuf', qr_code_data: 'signed-123',
  deliveryStatus: { email: { sent: true, recipient: 'a@example.com', timestamp: '2026-12-18 10:00' } },
};
const err = (status: number, message = 'raw server text') => ({ response: { status, data: { message } } });

describe('PRD 313 delivery error mapping', () => {
  beforeEach(() => vi.clearAllMocks());

  it('resend errors map by status/cause, never raw text', () => {
    expect(resendErrorMessage(err(400, 'The recipient must be a valid email address.'))).toMatch(/invalid email\/phone format/i);
    expect(resendErrorMessage(err(400, 'Maximum resend attempts exceeded'))).toMatch(/maximum resend attempts reached/i);
    expect(resendErrorMessage(err(403))).toMatch(/delivery blocked due to fraud/i);
    expect(resendErrorMessage(err(409))).toMatch(/delivery already in progress/i);
    expect(resendErrorMessage(err(429))).toMatch(/too many resend attempts, please wait a minute/i);
    expect(resendErrorMessage(err(500, 'SQLSTATE'))).toMatch(/delivery service temporarily unavailable/i);
    expect(resendErrorMessage(new Error('Network Error'))).not.toMatch(/Network Error/);
  });

  it('load errors map 403/404/500 for ticket and admin contexts', () => {
    expect(deliveryLoadErrorMessage(err(403), 'ticket')).toMatch(/access denied — you don't own this ticket/i);
    expect(deliveryLoadErrorMessage(err(403), 'admin')).toMatch(/only admins can view delivery dashboard/i);
    expect(deliveryLoadErrorMessage(err(403), 'settings')).toMatch(/access denied/i);
    expect(deliveryLoadErrorMessage(err(404), 'ticket')).toMatch(/ticket not found/i);
    expect(deliveryLoadErrorMessage(err(500, 'SQLSTATE'), 'ticket')).toMatch(/something went wrong/i);
    expect(deliveryLoadErrorMessage(new Error('Network Error'), 'ticket')).toMatch(/could not|something went wrong|connection/i);
  });

  it('settings extractErrorMessage is friendly (429/500/network/duplicate)', () => {
    expect(extractErrorMessage(err(429), 'fb')).toMatch(/too many/i);
    expect(extractErrorMessage(err(500, 'SQLSTATE'), 'fb')).toMatch(/something went wrong/i);
    expect(extractErrorMessage(new Error('Network Error'), 'Could not load.')).toBe('Could not load.');
    expect(extractErrorMessage({ response: { status: 422, data: { message: 'The email has already been taken.', errors: { email: ['The email has already been taken.'] } } } }, 'fb'))
      .toMatch(/already/i);
  });

  it('TicketStatusPage 401 redirects to login; 404 shows once with my-tickets link', async () => {
    apiGet.mockRejectedValue(err(401));
    const { unmount } = wrap(<TicketStatusPage />);
    expect(await screen.findByText('Login page')).toBeInTheDocument();
    unmount();
    apiGet.mockRejectedValue(err(404));
    wrap(<TicketStatusPage />);
    expect(await screen.findByText(/ticket not found/i)).toBeInTheDocument();
    // Not duplicated as banner + toast.
    expect(screen.getAllByText(/ticket not found/i)).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: /back to my tickets/i }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
  });

  it('TicketStatusPage resend 429 shows wait message', async () => {
    apiGet.mockResolvedValue({ data: ticketPayload });
    apiPost.mockRejectedValue(err(429, 'Too Many Attempts.'));
    wrap(<TicketStatusPage />);
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /Resend Code/i })[0]);
    expect(await screen.findByText(/too many resend attempts, please wait a minute/i)).toBeInTheDocument();
  });

  const adminRows = {
    data: [{ id: 1, ticket_code: 'TKT-1', recipient: 'a@example.com', channel: 'email', status: 'failed', attempts: 2 }],
    meta: { total: 1, last_page: 1, current_page: 1 },
  };
  const mockAdmin = (listImpl: (url: string, opts: any) => Promise<any>) => {
    apiGet.mockImplementation((url: string, opts: any) =>
      url.includes('/stats') ? Promise.resolve({ data: { data: { total: 1 } } }) : listImpl(url, opts));
  };

  it('Admin: filter/search failure keeps previous results and notifies', async () => {
    mockAdmin((_url, opts) =>
      opts?.params?.search ? Promise.reject(err(500, 'SQLSTATE')) : Promise.resolve({ data: adminRows }));
    wrap(<AdminDeliveryDashboardPage />, '/admin/delivery');
    expect(await screen.findByText('TKT-1')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/search deliveries/i), { target: { value: 'zzz' } });
    expect(await screen.findByText(/could not update|live updates paused|something went wrong/i, {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.getByText('TKT-1')).toBeInTheDocument();
    expect(screen.queryByText(/SQLSTATE/)).not.toBeInTheDocument();
  });

  it('Admin: initial 403 shows only-admins Access Denied with back link; 401 redirects', async () => {
    mockAdmin(() => Promise.reject(err(403)));
    const { unmount } = wrap(<AdminDeliveryDashboardPage />, '/admin/delivery');
    expect(await screen.findByText(/access denied — only admins/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /back to admin/i })).toBeInTheDocument();
    unmount();
    mockAdmin(() => Promise.reject(err(401)));
    wrap(<AdminDeliveryDashboardPage />, '/admin/delivery');
    expect(await screen.findByText('Login page')).toBeInTheDocument();
  });

  it('Admin: retry 500 shows Retry failed; export failure shows Export failed', async () => {
    mockAdmin(() => Promise.resolve({ data: adminRows }));
    apiPost.mockRejectedValue(err(500, 'SQLSTATE'));
    wrap(<AdminDeliveryDashboardPage />, '/admin/delivery');
    expect(await screen.findByText('TKT-1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^retry$/i }));
    expect(await screen.findByText(/retry failed, please try again/i)).toBeInTheDocument();
    const original = URL.createObjectURL;
    URL.createObjectURL = () => { throw new Error('blob blocked'); };
    try {
      fireEvent.click(screen.getByRole('button', { name: /export csv/i }));
      expect(await screen.findByText(/export failed, please try again/i)).toBeInTheDocument();
    } finally {
      URL.createObjectURL = original;
    }
  });
});

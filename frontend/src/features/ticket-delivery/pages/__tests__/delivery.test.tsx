import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiGet = vi.fn();
const apiPost = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: {
    get: (...args: unknown[]) => apiGet(...args),
    post: (...args: unknown[]) => apiPost(...args),
  },
}));
vi.mock('react-router-dom', () => ({
  useParams: () => ({}),
  useNavigate: () => vi.fn(),
  Link: ({ to, children, ...props }: any) => (
    <a href={typeof to === 'string' ? to : '#'} {...props}>{children}</a>
  ),
}));

// @ts-ignore -- JS module without declarations
import TicketStatusPage from '../TicketStatusPage';
// @ts-ignore -- JS module without declarations
import AdminDeliveryDashboardPage from '../AdminDeliveryDashboardPage';

const wrap = (ui: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

const ticketPayload = {
  id: 9, code: 'TKT-9', status: 'active', tier_name: 'VIP',
  event_name: 'Lagos Live', attendee_name: 'Amina Yusuf',
  qr_code_data: 'signed-payload-123',
  qr_verify_url: 'https://example.com/verify/generic',
  deliveryStatus: {
    email: { sent: true, recipient: 'amina@example.com', timestamp: '2026-12-18 10:00' },
  },
};

describe('TicketStatusPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders QR from qr_code_data and tolerates unreported channels', async () => {
    apiGet.mockResolvedValue({ data: ticketPayload });
    render(<TicketStatusPage />);
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: 'TKT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Ticket TKT-9 QR code/i })).toBeInTheDocument();
    // SMS/dashboard not reported by backend: honest 'Not sent yet'
    // (never an invented Pending), no crash.
    expect(screen.getAllByText('Not sent yet')).toHaveLength(2);
    expect(screen.getByText('Dispatched')).toBeInTheDocument();
  });

  it('fraud-held ticket shows Held state and no QR', async () => {
    apiGet.mockResolvedValue({ data: { ...ticketPayload, fraud_held: true } });
    render(<TicketStatusPage />);
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: 'TKT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));
    expect(await screen.findByText(/Ticket held for review/i)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /QR code/i })).not.toBeInTheDocument();
  });

  it('resend success only on backend success, failure toasts error', async () => {
    apiGet.mockResolvedValue({ data: ticketPayload });
    apiPost.mockRejectedValueOnce({ response: { data: { message: 'SMS provider down' } } });
    render(<TicketStatusPage />);
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: 'tkt-9' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: /Resend Code/i })[1]); // SMS
    // Resend targets the loaded ticket identity, not the typed input.
    await waitFor(() => expect(apiPost).toHaveBeenCalled());
    expect(apiPost.mock.calls[0][0]).toMatch(/^\/tickets\/TKT-9\/resend-/);
    // Raw provider text never reaches the UI (PRD 313 mapping).
    expect(await screen.findByText(/could not resend your ticket/i)).toBeInTheDocument();
    expect(screen.queryByText(/SMS provider down/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/resend initiated/i)).not.toBeInTheDocument();

    apiPost.mockResolvedValue({ data: { ok: true } });
    const buttons = screen.getAllByRole('button', { name: /Resend Code/i });
    fireEvent.click(buttons[0]);
    expect(await screen.findByText(/Ticket resend initiated via EMAIL/i)).toBeInTheDocument();
    expect(apiPost).toHaveBeenCalledWith('/tickets/TKT-9/resend-email');
  });
});

describe('AdminDeliveryDashboardPage', () => {
  beforeEach(() => vi.clearAllMocks());

  const stats = { data: { total: 12, pending: 2, sent: 6, delivered: 3, failed: 1 } };
  const list = {
    data: {
      data: [
        {
          id: 5, ticket_code: 'TKT-5', recipient: 'a@example.com', channel: 'email',
          status: 'failed', attempts: 3, last_error: 'Mailbox full',
          updated_at: '2026-12-18T10:00:00Z',
        },
        {
          id: 6, ticket_code: 'TKT-6', recipient: 'b@example.com', channel: 'sms',
          status: 'delivered', attempts: 1, updated_at: '2026-12-18T11:00:00Z',
        },
      ],
      meta: { current_page: 1, last_page: 2, total: 25, per_page: 20 },
    },
  };

  it('renders stats and rows, paginates and filters via backend params', async () => {
    apiGet.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/stats') ? stats : list));
    wrap(<AdminDeliveryDashboardPage />);
    expect(await screen.findByText('TKT-5')).toBeInTheDocument();
    expect(screen.getByText('Total deliveries')).toBeInTheDocument();
    expect(screen.getByText('12')).toBeInTheDocument();
    expect(screen.getByText('Mailbox full')).toBeInTheDocument();
    expect(apiGet).toHaveBeenCalledWith('/admin/delivery/stats');
    expect(apiGet).toHaveBeenCalledWith('/admin/delivery', {
      params: { page: 1, per_page: 20 },
    });
    // Delivered rows have no retry action; failed rows do.
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Delivery status/i), { target: { value: 'failed' } });
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/admin/delivery', {
      params: { page: 1, per_page: 20, status: 'failed' },
    }));

    await waitFor(() => expect(screen.getByRole('button', { name: /Next/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/admin/delivery', {
      params: { page: 2, per_page: 20, status: 'failed' },
    }));
  });

  it('retry success refetches; failure stays visible with row unchanged', async () => {
    apiGet.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/stats') ? stats : list));
    apiPost.mockRejectedValueOnce({ response: { status: 500, data: { message: 'Provider timeout' } } });
    wrap(<AdminDeliveryDashboardPage />);
    expect(await screen.findByText('TKT-5')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/retry failed, please try again/i);
    expect(alert).not.toHaveTextContent('Provider timeout');
    expect(apiPost).toHaveBeenCalledWith('/admin/delivery/events/5/retry');
    // Row still there, still failed — failure did not fake success.
    expect(screen.getByText('TKT-5')).toBeInTheDocument();
    expect(screen.getByText('failed')).toBeInTheDocument();

    apiPost.mockResolvedValue({ data: { ok: true } });
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/queued for retry/i)).toBeInTheDocument();
  });

  it('falls back to resend only when retry route is absent (404)', async () => {
    apiGet.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/stats') ? stats : list));
    apiPost
      .mockRejectedValueOnce({ response: { status: 404, data: {} } })
      .mockResolvedValue({ data: { ok: true } });
    wrap(<AdminDeliveryDashboardPage />);
    expect(await screen.findByText('TKT-5')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(/queued for retry/i)).toBeInTheDocument();
    expect(apiPost).toHaveBeenNthCalledWith(1, '/admin/delivery/events/5/retry');
    expect(apiPost).toHaveBeenNthCalledWith(2, '/admin/delivery/events/5/resend');
  });

  it('empty and error states are distinct', async () => {
    apiGet.mockImplementation((url: string) =>
      Promise.resolve(url.endsWith('/stats')
        ? { data: { total: 0 } }
        : { data: { data: [], meta: { current_page: 1, last_page: 1, total: 0 } } }));
    const { unmount } = wrap(<AdminDeliveryDashboardPage />);
    expect(await screen.findByText('No delivery events yet')).toBeInTheDocument();
    unmount();

    apiGet.mockRejectedValue({ response: { data: { message: 'Delivery service down' } } });
    wrap(<AdminDeliveryDashboardPage />);
    expect(await screen.findByText('Unable to load deliveries')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try Again/i })).toBeInTheDocument();
  });
});

describe('PRD 203 additions', () => {
  beforeEach(() => vi.clearAllMocks());

  it('ticket status: failed delivery shows reason, troubleshooting, resend and PDF', async () => {
    apiGet.mockResolvedValue({ data: {
      ...ticketPayload,
      deliveryStatus: { email: { sent: false, status: 'failed', recipient: 'amina@example.com' } },
      events: [{ id: 1, channel: 'email', status: 'failed', error_message: 'Mailbox full', attempt_count: 3, created_at: '2026-12-18 10:00' }],
    } });
    apiPost.mockResolvedValue({ data: { ok: true } });
    render(<TicketStatusPage />);
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: 'TKT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));
    expect(await screen.findByText(/Delivery failed via email/)).toBeInTheDocument();
    expect(screen.getByText('Mailbox full')).toBeInTheDocument();
    expect(screen.getByText(/spam or junk folder/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download PDF' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Resend Ticket' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledWith('/tickets/TKT-9/resend-email'));
  });

  it('ticket status: 403 shows access denied with back link', async () => {
    apiGet.mockRejectedValue({ response: { status: 403, data: {} } });
    render(<TicketStatusPage />);
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: 'TKT-9' } });
    fireEvent.click(screen.getByRole('button', { name: /Check Status/i }));
    expect((await screen.findAllByText(/Access Denied — you don't own this ticket/)).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: /Back to my tickets/ })[0]).toHaveAttribute('href', '/my-tickets');
  });

  it('admin: method breakdown, channel/date filters, bulk retry, CSV, realtime toggle', async () => {
    const stats2 = { data: { total: 12, by_status: { failed: 1, delivered: 3 }, by_channel: { email: 9, sms: 3 }, success_rate: 75, delivered_last_24h: 4, failed: 1, avg_delivery_seconds: 120 } };
    const list2 = { data: { data: [
      { id: 5, ticket_reference: 'TKT-5', recipient: 'a@example.com', channel: 'email', status: 'failed', attempt_count: 3, error_message: 'Mailbox full', created_at: '2026-12-18 10:00' },
      { id: 7, ticket_reference: 'TKT-7', recipient: 'c@example.com', channel: 'sms', status: 'failed', attempt_count: 1, created_at: '2026-12-18 11:00' },
    ], meta: { current_page: 1, last_page: 1, total: 2, per_page: 20 } } };
    apiGet.mockImplementation((url: string) => Promise.resolve(url.endsWith('/stats') ? stats2 : list2));
    apiPost.mockResolvedValue({ data: { ok: true } });
    wrap(<AdminDeliveryDashboardPage />);
    expect(await screen.findByText('Delivered (24h)')).toBeInTheDocument();
    expect(screen.getByText('75%')).toBeInTheDocument();
    expect(screen.getByLabelText('Delivery method breakdown')).toHaveTextContent('email');
    expect(screen.getByLabelText('Real-time updates')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
    fireEvent.change(screen.getByLabelText('Delivery method', { selector: 'select' }), { target: { value: 'sms' } });
    await waitFor(() => expect(apiGet).toHaveBeenCalledWith('/admin/delivery', expect.objectContaining({
      params: expect.objectContaining({ channel: 'sms' }),
    })));
    fireEvent.click(screen.getByLabelText('Select delivery 5 for bulk retry'));
    fireEvent.click(screen.getByLabelText('Select delivery 7 for bulk retry'));
    fireEvent.click(screen.getByRole('button', { name: 'Retry selected' }));
    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(2));
    expect(apiPost).toHaveBeenCalledWith('/admin/delivery/events/5/retry');
    expect(apiPost).toHaveBeenCalledWith('/admin/delivery/events/7/retry');
  });
});

describe('PRD 259 delivery wiring', () => {
  beforeEach(() => vi.clearAllMocks());
  it('ticket status always offers Back to my tickets (deep-link safe)', () => {
    render(<TicketStatusPage />);
    expect(screen.getByRole('link', { name: /Back to my tickets/ })).toHaveAttribute('href', '/my-tickets');
  });
  it('admin delivery offers Back to admin dashboard', async () => {
    apiGet.mockResolvedValue({ data: { data: [], meta: { current_page: 1, last_page: 1, total: 0 } } });
    wrap(<AdminDeliveryDashboardPage />);
    expect(await screen.findByRole('link', { name: /Back to admin dashboard/ })).toHaveAttribute('href', '/admin');
  });
});

describe('TicketStatusPage submit gating (slice B)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('Check Status is disabled with an empty or whitespace ticket code', () => {
    render(<TicketStatusPage />);
    const check = screen.getByRole('button', { name: /Check Status/i });
    expect(check).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: '   ' } });
    expect(check).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Ticket Code/i), { target: { value: 'TKT-9' } });
    expect(check).not.toBeDisabled();
  });
});

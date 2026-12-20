import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ ticketId: 't1' }),
  Navigate: () => <div>redirect</div>,
  Link: ({ to, children, ...props }: any) => <a href={typeof to === 'string' ? to : '#'} {...props}>{children}</a>,
}));
vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn() },
}));

import { api } from '../../../../lib/api';
// @ts-ignore -- JS module without declarations
import TicketDetailPage from '../TicketDetailPage';
// @ts-ignore -- JS module without declarations
import UserTicketsDashboardPage from '../UserTicketsDashboardPage';

const mockedApi = api as unknown as { get: ReturnType<typeof vi.fn> };
const future = new Date(Date.now() + 7 * 86400000).toISOString();

const wrap = (ui: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

describe('TicketDetailPage (my-tickets detail)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders real fields and a QR from the backend payload; refund only when eligible', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        id: 't1', code: 'TKT-9', status: 'active', type: 'VIP',
        eventName: 'Lagos Live', eventDate: future, venue: 'Eko Hall',
        holderName: 'Amina Yusuf', qr_code_data: 'signed-payload-123',
        refund_eligible: true,
      },
    });
    wrap(<TicketDetailPage />);
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.getByText(/VIP/)).toBeInTheDocument();
    expect(screen.getByText(/Eko Hall/)).toBeInTheDocument();
    expect(screen.getByText(/Amina Yusuf/)).toBeInTheDocument();
    expect(screen.getByText(/Code: TKT-9/)).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /Ticket TKT-9 QR code/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Request Refund/i })).toBeInTheDocument();
    expect(screen.queryByText(/transfer/i)).not.toBeInTheDocument();
  });

  it('hides refund when not eligible and shows no fabricated QR', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        id: 't1', code: 'TKT-9', status: 'used', checked_in: true,
        eventName: 'Lagos Live', eventDate: future, refund_eligible: false,
      },
    });
    wrap(<TicketDetailPage />);
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.getByText(/Checked in/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
    expect(screen.getByText(/QR code not available/)).toBeInTheDocument();
    expect(screen.getByText(/Show code/)).toBeInTheDocument();
  });
});

describe('UserTicketsDashboardPage (my-tickets list)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders real event/tier/venue/code fields', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        data: [{
          id: 't1', ticket_id: 'TKT-9', status: 'active', tier_name: 'VIP',
          event_name: 'Lagos Live', event_start: future, event_venue: 'Eko Hall',
          refund_eligible: true,
        }],
      },
    });
    wrap(<UserTicketsDashboardPage />);
    expect((await screen.findAllByText('Lagos Live')).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/VIP/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Eko Hall/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Code: TKT-9/)).toBeInTheDocument();
    expect(screen.queryByText(/Ticket #t1/)).not.toBeInTheDocument();
  });
});


describe('TicketDetailPage held + refund link', () => {
  beforeEach(() => vi.clearAllMocks());

  it('fraud-held ticket shows Held state and no QR', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        id: 't1', code: 'TKT-9', status: 'active', eventName: 'Lagos Live',
        eventDate: future, qr_code_data: 'signed-payload-123', fraud_held: true,
        refund_eligible: false,
      },
    });
    wrap(<TicketDetailPage />);
    expect(await screen.findByText(/Ticket held for review/i)).toBeInTheDocument();
    expect(screen.getByText(/Held for review/)).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: /QR code/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
  });

  it('View Refund Status links with refund_request_id', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        id: 't1', code: 'TKT-9', status: 'active', eventName: 'Lagos Live',
        eventDate: future, qr_code_data: 'payload',
        refund_request_id: 42, refund_status: 'pending', refund_eligible: false,
      },
    });
    wrap(<TicketDetailPage />);
    const link = await screen.findByRole('link', { name: /View Refund Status/i });
    expect(link).toHaveAttribute('href', '/my-tickets/t1/refund-status?refundRequestId=42');
    expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
  });

  it('no refund button when refund_eligible is absent, however usable', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        id: 't1', code: 'TKT-9', status: 'active', eventName: 'Lagos Live',
        eventDate: future, qr_code_data: 'payload',
      },
    });
    wrap(<TicketDetailPage />);
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Request Refund/i })).not.toBeInTheDocument();
  });
});

describe('UserTicketsDashboardPage pagination/search/filter', () => {
  beforeEach(() => vi.clearAllMocks());

  const page = (n: number) => ({
    data: {
      data: [{
        id: `t${n}`, ticket_id: `TKT-${n}`, status: 'active', tier_name: 'VIP',
        event_name: `Event ${n}`, event_start: future, event_venue: 'Eko Hall',
      }],
      meta: { current_page: n, last_page: 3, total: 25, per_page: 10 },
    },
  });

  it('requests page/per_page and paginates on the server', async () => {
    mockedApi.get.mockImplementation((_url: string, opts: any) =>
      Promise.resolve(page(opts.params.page)));
    wrap(<UserTicketsDashboardPage />);
    expect((await screen.findAllByText('Event 1')).length).toBeGreaterThan(0);
    expect(mockedApi.get).toHaveBeenCalledWith('/my-tickets', {
      params: { page: 1, per_page: 10 },
    });
    expect(screen.getByText('Page 1 of 3')).toBeInTheDocument();
    expect(screen.getByText(/25 tickets/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Next/i }));
    expect((await screen.findAllByText('Event 2')).length).toBeGreaterThan(0);
    expect(mockedApi.get).toHaveBeenCalledWith('/my-tickets', {
      params: { page: 2, per_page: 10 },
    });
  });

  it('sends search and upcoming/past filter params, resetting to page 1', async () => {
    mockedApi.get.mockResolvedValue(page(1));
    wrap(<UserTicketsDashboardPage />);
    expect((await screen.findAllByText('Event 1')).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab', { name: 'Upcoming' }));
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/my-tickets', {
      params: { page: 1, per_page: 10, filter: 'upcoming' },
    }));
    fireEvent.change(screen.getByLabelText(/Search tickets/i), { target: { value: 'lagos' } });
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/my-tickets', {
      params: { page: 1, per_page: 10, search: 'lagos', filter: 'upcoming' },
    }), { timeout: 2000 });
  });

  it('held tickets are labelled Held in the list', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        data: [{
          id: 't1', ticket_id: 'TKT-9', status: 'active', event_name: 'Lagos Live',
          event_start: future, fraud_held: true, qr_code_data: 'payload',
        }],
        meta: { current_page: 1, last_page: 1, total: 1 },
      },
    });
    wrap(<UserTicketsDashboardPage />);
    expect((await screen.findAllByText(/Held/)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('img', { name: /QR code/i })).not.toBeInTheDocument();
    expect(screen.getAllByText(/QR disabled/i).length).toBeGreaterThan(0);
  });

  it('filtered empty state is distinct from no tickets', async () => {
    mockedApi.get.mockResolvedValue({
      data: { data: [], meta: { current_page: 1, last_page: 1, total: 0 } },
    });
    wrap(<UserTicketsDashboardPage />);
    expect(await screen.findByText('No tickets yet')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Past' }));
    expect(await screen.findByText('No matching tickets')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Clear search/i })).toBeInTheDocument();
  });
});

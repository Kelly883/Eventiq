import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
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
    expect(screen.getByText(/QR code not yet available/)).toBeInTheDocument();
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
    expect(await screen.findByText('Lagos Live')).toBeInTheDocument();
    expect(screen.getByText(/VIP/)).toBeInTheDocument();
    expect(screen.getByText(/Eko Hall/)).toBeInTheDocument();
    expect(screen.getByText(/Code: TKT-9/)).toBeInTheDocument();
    expect(screen.queryByText(/Ticket #t1/)).not.toBeInTheDocument();
  });
});

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u1' }, loading: false, checkAdminAccess: () => true }),
}));

import { api } from '../../../../lib/api';
// @ts-ignore JS pages
import UserRefundRequestPage from '../UserRefundRequestPage';
// @ts-ignore
import UserRefundStatusPage from '../UserRefundStatusPage';
// @ts-ignore
import AdminRefundDashboardPage from '../AdminRefundDashboardPage';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;
const httpError = (status: number) => ({ response: { status, data: { message: `HTTP ${status}` } } });

const renderAt = (path: string, routePath: string, element: React.ReactElement) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes><Route path={routePath} element={element} /></Routes>
  </MemoryRouter>,
);

describe('UserRefundRequestPage prefetch', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the form only after an eligible owned ticket loads', async () => {
    mockedApi.get.mockResolvedValue({
      data: { id: 't1', code: 'TKT-9', eventName: 'Lagos Live', refund_eligible: true },
    });
    renderAt('/my-tickets/t1/refund-request', '/my-tickets/:ticketId/refund-request', <UserRefundRequestPage />);
    expect(await screen.findByLabelText(/Refund Reason/i)).toBeInTheDocument();
    expect(screen.getAllByText(/TKT-9/).length).toBeGreaterThan(0);
    expect(screen.getByLabelText(/Ticket summary/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/I understand the refund terms/i)).toBeInTheDocument();
    expect(mockedApi.get).toHaveBeenCalledWith('/tickets/t1');
  });

  it.each([
    [403, /Not your ticket/i],
    [404, /Ticket not found/i],
  ])('blocks the form on %s before rendering it', async (status, heading) => {
    mockedApi.get.mockRejectedValue(httpError(status as number));
    renderAt('/my-tickets/t1/refund-request', '/my-tickets/:ticketId/refund-request', <UserRefundRequestPage />);
    expect(await screen.findByText(heading as RegExp)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Refund Reason/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to ticket/i })).toHaveAttribute('href', '/my-tickets/t1');
  });

  it('ineligible ticket shows the backend reason and status link', async () => {
    mockedApi.get.mockResolvedValue({
      data: {
        id: 't1', code: 'TKT-9', refund_eligible: false, refund_request_id: 'r-7',
        refund_eligibility: { eligible: false, reason: 'A refund request for this ticket is already in progress.' },
      },
    });
    renderAt('/my-tickets/t1/refund-request', '/my-tickets/:ticketId/refund-request', <UserRefundRequestPage />);
    expect(await screen.findByText(/already in progress/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Refund Reason/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /View refund status/i }))
      .toHaveAttribute('href', '/my-tickets/t1/refund-status?refundRequestId=r-7');
  });
});

describe('UserRefundStatusPage bare deep link', () => {
  beforeEach(() => vi.clearAllMocks());

  it('resolves the latest refund by ticket and shows reference + back link', async () => {
    mockedApi.get
      .mockResolvedValueOnce({ data: { id: 't1', code: 'TKT-9', refund_request_id: 'r-7' } })
      .mockResolvedValueOnce({
        data: {
          data: {
            refundRequestId: 'r-7', referenceNumber: 'REF-7', ticketId: 't1', status: 'pending',
            statusLabel: 'Pending', currency: 'NGN', refundAmount: '100.00',
            formattedRefundAmount: 'NGN 100.00', reason: 'duplicate_purchase',
            refundMethod: 'original_payment_method', createdAt: '2026-12-01T00:00:00Z',
            ticket: { id: 't1', event: { title: 'Lagos Live' } },
          },
        },
      });
    renderAt('/my-tickets/t1/refund-status', '/my-tickets/:ticketId/refund-status', <UserRefundStatusPage />);
    expect(await screen.findByText(/REF-7/)).toBeInTheDocument();
    expect(screen.getByText(/Ticket reference: TKT-9/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Back to ticket/i })).toHaveAttribute('href', '/my-tickets/t1');
    expect(mockedApi.get).toHaveBeenNthCalledWith(1, '/tickets/t1');
    expect(mockedApi.get).toHaveBeenNthCalledWith(2, '/refunds/status/r-7', { params: undefined });
  });

  it('no refund yet: explains and links to request', async () => {
    mockedApi.get.mockResolvedValue({
      data: { id: 't1', code: 'TKT-9', eventName: 'Lagos Live', refund_eligible: true },
    });
    renderAt('/my-tickets/t1/refund-status', '/my-tickets/:ticketId/refund-status', <UserRefundStatusPage />);
    expect(await screen.findByText(/No refund request has been made for ticket TKT-9/i)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Request a refund/i }))
      .toHaveAttribute('href', '/my-tickets/t1/refund-request');
  });
});

describe('AdminRefundDashboardPage search / detail / filter validation', () => {
  beforeEach(() => vi.clearAllMocks());

  const refund = {
    refundRequestId: 'r-7', referenceNumber: 'REF-7', ticketId: 't1', eventId: 3,
    status: 'pending', statusLabel: 'Pending', currency: 'NGN', refundAmount: '100.00',
    formattedRefundAmount: 'NGN 100.00', reason: 'duplicate_purchase',
    refundMethod: 'original_payment_method', createdAt: '2026-12-01T00:00:00Z',
    appealCount: 0, user: { name: 'Amina Yusuf', email: 'amina@example.com' },
    ticket: { id: 't1', event: { title: 'Lagos Live' } }, explanation: 'Charged twice',
  };

  it('searches by reference/user and opens a detail view', async () => {
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/admin/refunds/r-7') return Promise.resolve({ data: { data: refund } });
      return Promise.resolve({ data: { data: [refund], meta: { total: 1, current_page: 1, last_page: 1 } } });
    });
    render(<MemoryRouter><AdminRefundDashboardPage /></MemoryRouter>);
    expect(await screen.findByText('REF-7')).toBeInTheDocument();
    expect(screen.getByText('Amina Yusuf')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Search reference/i), { target: { value: 'amina' } });
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/admin/refunds', {
      params: { search: 'amina', pagination: 'cursor', per_page: 20 }, // step 236 cursor
    }));

    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(await screen.findByText(/Charged twice/)).toBeInTheDocument();
    expect(screen.getAllByText(/amina@example.com/).length).toBeGreaterThanOrEqual(2); // table buyer-email column + detail
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/refunds/r-7');
  });

  it('invalid event filter is flagged and not sent', async () => {
    mockedApi.get.mockResolvedValue({ data: { data: [], meta: { total: 0, current_page: 1, last_page: 1 } } });
    render(<MemoryRouter><AdminRefundDashboardPage /></MemoryRouter>);
    expect(await screen.findByText(/No refund requests/i)).toBeInTheDocument();
    const callsBefore = mockedApi.get.mock.calls.length;
    fireEvent.change(screen.getByLabelText('Event ID'), { target: { value: '-2' } });
    expect(await screen.findByText(/positive whole number/i)).toBeInTheDocument();
    expect(mockedApi.get.mock.calls.length).toBe(callsBefore);
  });
});

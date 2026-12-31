import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const showToast = vi.fn();
vi.mock('../../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
  showToast: (...a: unknown[]) => showToast(...a),
}));
vi.mock('../../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'u1' }, loading: false, checkAdminAccess: () => true }),
}));

import { api } from '../../../../lib/api';
// @ts-ignore JS page
import UserRefundRequestPage from '../UserRefundRequestPage';
// @ts-ignore JS page
import UserRefundStatusPage from '../UserRefundStatusPage';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;
const renderAt = (path: string, routePath: string, element: React.ReactElement) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path={routePath} element={element} />
      <Route path="/my-tickets/:ticketId/refund-status" element={<div>status page</div>} />
    </Routes>
  </MemoryRouter>,
);

describe('PRD 264 refund wiring', () => {
  beforeEach(() => vi.clearAllMocks());

  it('request page shows Home > My Tickets > Event > Refund Request breadcrumbs', async () => {
    mockedApi.get.mockResolvedValue({
      data: { id: 't1', code: 'TKT-9', eventName: 'Lagos Live', refund_eligible: true },
    });
    renderAt('/my-tickets/t1/refund-request', '/my-tickets/:ticketId/refund-request', <UserRefundRequestPage />);
    const nav = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(nav).toHaveTextContent('Home');
    expect(nav).toHaveTextContent('My Tickets');
    expect(nav).toHaveTextContent('Lagos Live');
    expect(nav).toHaveTextContent('Refund Request');
    expect(screen.getByRole('link', { name: 'Lagos Live' })).toHaveAttribute('href', '/my-tickets/t1');
  });

  it('submitting shows a success toast + confirmation (209), then lands on status', async () => {
    mockedApi.get.mockResolvedValue({
      data: { id: 't1', code: 'TKT-9', eventName: 'Lagos Live', refund_eligible: true },
    });
    mockedApi.post.mockResolvedValue({
      data: { data: { id: 'r-7', referenceNumber: 'REF-2026-7', status: 'pending' } },
    });
    renderAt('/my-tickets/t1/refund-request', '/my-tickets/:ticketId/refund-request', <UserRefundRequestPage />);
    fireEvent.change(await screen.findByLabelText(/Refund Reason/i), { target: { value: 'other' } });
    fireEvent.click(screen.getByLabelText(/I understand the refund terms/i));
    fireEvent.click(screen.getByRole('button', { name: 'Request Refund' }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(
      'Refund request submitted',
      expect.stringContaining('REF-2026-7'),
      'success',
    ));
    // PRD 209: confirmation screen first, with reference + timeline.
    expect(await screen.findByRole('heading', { name: 'Refund request submitted' })).toBeInTheDocument();
    expect(screen.getByText('REF-2026-7')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'View Status' }));
    expect(await screen.findByText('status page')).toBeInTheDocument();
  });

  it('status page shows breadcrumbs ending in Refund Status', async () => {
    mockedApi.get
      .mockResolvedValueOnce({ data: { id: 't1', code: 'TKT-9', eventName: 'Lagos Live', refund_request_id: 'r-7' } })
      .mockResolvedValueOnce({
        data: {
          data: {
            id: 'r-7', referenceNumber: 'REF-2026-7', status: 'pending',
            refund_amount: 5000, currency: 'NGN', reason: 'other',
            refund_method: 'original_payment_method', created_at: '2026-12-20T00:00:00Z',
          },
        },
      });
    renderAt('/my-tickets/t1/refund-status', '/my-tickets/:ticketId/refund-status', <UserRefundStatusPage />);
    const nav = await screen.findByRole('navigation', { name: 'Breadcrumb' });
    expect(nav).toHaveTextContent('Home');
    expect(nav).toHaveTextContent('My Tickets');
    expect(nav).toHaveTextContent('Refund Status');
    expect(screen.getByRole('link', { name: /Back to ticket/i })).toHaveAttribute('href', '/my-tickets/t1');
  });
});

describe('refund request submit gating (slice B)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('Request Refund is disabled until a reason is chosen and terms accepted', async () => {
    mockedApi.get.mockResolvedValue({
      data: { id: 't1', code: 'TKT-9', eventName: 'Lagos Live', refund_eligible: true },
    });
    renderAt('/my-tickets/t1/refund-request', '/my-tickets/:ticketId/refund-request', <UserRefundRequestPage />);
    const submit = await screen.findByRole('button', { name: 'Request Refund' });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/Refund Reason/i), { target: { value: 'other' } });
    expect(submit).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/I understand the refund terms/i));
    expect(submit).not.toBeDisabled();
    fireEvent.click(screen.getByLabelText(/I understand the refund terms/i));
    expect(submit).toBeDisabled();
  });
});

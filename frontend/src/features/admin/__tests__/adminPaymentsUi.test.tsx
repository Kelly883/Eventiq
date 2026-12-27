import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));

import { api } from '../../../lib/api';
// @ts-ignore JSX page
import AdminPaymentReconciliationPage from '../pages/AdminPaymentReconciliationPage';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const payment = {
  id: 'p1', orderId: 'o1', amount: '5000.00', currency: 'NGN',
  paymentMethod: 'card', gateway: 'paystack', status: 'success',
  gatewayReference: 'REF-1', timestamp: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
  buyerEmail: 'amina@example.com', refundedAmount: '500.00',
  fees: '75.00', netAmount: '4925.00',
  pendingRefundRequestId: 'r1', pendingRefundAmount: '1500.50',
  pendingRefundCurrency: 'NGN', pendingRefundReason: 'event_cancelled',
  pendingRefundCount: 2,
};

const report = {
  currency: 'NGN',
  byStatus: { success: { count: 1, gross: '5000.00', net: '4925.00', fees: '75.00', refunded: '500.00' } },
  byCurrency: {
    NGN: { success: { count: 1, gross: '5000.00', net: '4925.00', fees: '75.00', refunded: '500.00' } },
    USD: { success: { count: 1, gross: '50.00', net: '48.00', fees: '2.00', refunded: '0.00' } },
  },
  byMethod: [
    { paymentMethod: 'card', currency: 'NGN', count: 1, gross: '5000.00', refunded: '500.00' },
  ],
};

const okResponse = (overrides: Record<string, unknown> = {}) => ({
  data: {
    data: [payment], currentPage: 1, lastPage: 1, perPage: 20, total: 1,
    report, chart: [],
    ...overrides,
  },
});

describe('Admin payments UI/UX', () => {
  beforeEach(() => vi.clearAllMocks());

  it('masks buyer email, humanizes method/gateway, relative time, honest subtitle', async () => {
    mockedApi.get.mockResolvedValue(okResponse());
    const { container } = render(<MemoryRouter><AdminPaymentReconciliationPage /></MemoryRouter>);
    expect(await screen.findByText(/am\*\*\*@example\.com/)).toBeInTheDocument();
    expect(screen.queryByText('amina@example.com')).not.toBeInTheDocument();
    expect(screen.getAllByText('Card').length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText('Paystack').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText(/5m ago|5 minutes ago/)).toBeInTheDocument();
    // Subtitle no longer overpromises order/ticket matching.
    expect(screen.queryByText(/Match gateway payments against orders/)).not.toBeInTheDocument();
    expect(screen.getByText(/per-currency totals/)).toBeInTheDocument();
    // No emoji header icon.
    expect(container.textContent).not.toContain('💳');
    // Honest count line.
    expect(screen.getByText(/Showing 1 of 1 payments/)).toBeInTheDocument();
    // Pending refund is visible in the row, not only behind the button.
    expect(screen.getAllByText(/Refund pending/).length).toBeGreaterThanOrEqual(1);
  });

  it('filters have visible labels, 16px phone inputs and clear action when active', async () => {
    mockedApi.get.mockResolvedValue(okResponse());
    render(<MemoryRouter initialEntries={['/admin/payments?status=failed']}><AdminPaymentReconciliationPage /></MemoryRouter>);
    await screen.findByText(/Showing 1 of 1 payments/);
    for (const label of ['Search', 'Status', 'Method', 'From date', 'To date']) {
      expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(1);
    }
    const search = screen.getByLabelText(/Search reference or email/);
    expect(search.className).toContain('text-base');
    expect(search.className).toContain('min-h-[44px]');
    expect(screen.getAllByRole('button', { name: 'Clear filters' }).length).toBeGreaterThanOrEqual(1);
  });

  it('refund modal labels partial refund, masks email, Escape closes', async () => {
    mockedApi.get.mockResolvedValue(okResponse());
    render(<MemoryRouter><AdminPaymentReconciliationPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Refund payment REF-1/ }));
    expect(await screen.findByText('Partial refund')).toBeInTheDocument();
    expect(screen.getByText(/Reason: Event cancelled/)).toBeInTheDocument();
    expect(screen.queryByText(/amina@example\.com/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/am\*\*\*@example\.com/).length).toBeGreaterThanOrEqual(2);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('true-empty is distinct and intentional', async () => {
    mockedApi.get.mockResolvedValue(okResponse({
      data: [], total: 0,
      report: { currency: 'NGN', byStatus: {}, byCurrency: {}, byMethod: [] },
    }));
    render(<MemoryRouter><AdminPaymentReconciliationPage /></MemoryRouter>);
    expect(await screen.findByText('No payments yet')).toBeInTheDocument();
    expect(screen.getByText(/Payments will appear here/)).toBeInTheDocument();
  });
});

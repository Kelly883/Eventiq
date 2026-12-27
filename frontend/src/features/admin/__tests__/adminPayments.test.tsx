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
// @ts-ignore JSX component
import { PaymentFilters } from '../components/payments/PaymentFilters';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const payment = {
  id: 'p1', orderId: 'o1', amount: '5000.00', currency: 'NGN',
  paymentMethod: 'card', gateway: 'paystack', status: 'success',
  gatewayReference: 'REF-1', timestamp: '2026-01-01T00:00:00Z',
  buyerEmail: 'amina@example.com', refundedAmount: '0.00',
  fees: '75.00', netAmount: '4925.00',
  pendingRefundRequestId: 'r1', pendingRefundAmount: '1500.50',
  pendingRefundCurrency: 'NGN', pendingRefundReason: 'event_cancelled',
  pendingRefundCount: 2,
};

const report = {
  currency: 'NGN',
  byStatus: { success: { count: 1, gross: '5000.00', net: '4925.00', fees: '75.00', refunded: '0.00' } },
  byCurrency: {
    NGN: { success: { count: 1, gross: '5000.00', net: '4925.00', fees: '75.00', refunded: '0.00' } },
    USD: { success: { count: 1, gross: '50.00', net: '48.00', fees: '2.00', refunded: '0.00' } },
  },
  byMethod: [
    { paymentMethod: 'card', currency: 'NGN', count: 1, gross: '5000.00', refunded: '0.00' },
    { paymentMethod: 'card', currency: 'USD', count: 1, gross: '50.00', refunded: '0.00' },
  ],
};

const okResponse = (overrides: Record<string, unknown> = {}) => ({
  data: {
    data: [payment], currentPage: 1, lastPage: 1, perPage: 20, total: 1,
    report, chart: [{ day: '2026-01-01', status: 'success', currency: 'USD', count: 1, gross: '50.00', refunded: '0.00' }],
    ...overrides,
  },
});

describe('AdminPaymentReconciliationPage', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders amounts per currency, never summed across currencies', async () => {
    mockedApi.get.mockResolvedValue(okResponse());
    render(<MemoryRouter><AdminPaymentReconciliationPage /></MemoryRouter>);
    // Table amount formatted with separators + currency.
    expect((await screen.findAllByText('NGN 5,000.00')).length).toBeGreaterThanOrEqual(1);
    // Both currencies labelled in the report and the method chart.
    expect(screen.getAllByText('USD').length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText('USD 50.00').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/Successful Gross by Payment Method/)).toBeInTheDocument();
    // No cross-currency total like 5,050 anywhere.
    expect(screen.queryByText(/5,050/)).not.toBeInTheDocument();
  });

  it('refund modal shows the pending request amount, not the full payment', async () => {
    mockedApi.get.mockResolvedValue(okResponse());
    render(<MemoryRouter><AdminPaymentReconciliationPage /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: /Refund payment REF-1/ }));
    expect(await screen.findByText('Refund NGN 1,500.50?')).toBeInTheDocument();
    expect(screen.getByText('Original payment')).toBeInTheDocument();
    expect(screen.getAllByText('NGN 5,000.00').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/2 pending refund requests/)).toBeInTheDocument();
    expect(screen.getByText(/Event cancelled/)).toBeInTheDocument();
  });

  it('initial load error is distinct from an empty result', async () => {
    mockedApi.get.mockRejectedValue({ response: { status: 500, data: { message: 'Server exploded' } } });
    render(<MemoryRouter><AdminPaymentReconciliationPage /></MemoryRouter>);
    expect(await screen.findByText(/Payments could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByText('No payments found')).not.toBeInTheDocument();
  });

  it('filtered-empty offers clear filters', async () => {
    mockedApi.get.mockResolvedValue(okResponse({ data: [], total: 0, report: { currency: 'NGN', byStatus: {}, byCurrency: {}, byMethod: [] }, chart: [] }));
    render(<MemoryRouter initialEntries={['/admin/payments?status=failed']}><AdminPaymentReconciliationPage /></MemoryRouter>);
    expect(await screen.findByText(/No payments match these filters/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Clear filters' }).length).toBeGreaterThanOrEqual(1);
  });

  it('status filter offers all 14 enum values', () => {
    render(<PaymentFilters filters={{}} onFiltersChange={() => {}} />);
    const select = screen.getByLabelText('Status') as HTMLSelectElement;
    // All statuses + 14 enum values.
    expect(select.options).toHaveLength(15);
    expect([...select.options].map((o) => o.value)).toContain('charged_back');
    expect([...select.options].map((o) => o.value)).toContain('refund_failed');
  });
});

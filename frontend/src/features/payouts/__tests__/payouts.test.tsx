import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../../lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  showToast: vi.fn(),
}));
vi.mock('../../auth/context/AuthContext', () => ({
  useAuthContext: () => ({ user: { id: 'admin-1' }, loading: false, checkAdminAccess: () => true }),
}));

import { api } from '../../../lib/api';
// @ts-ignore JS modules
import { mapPayout, mapSummary, payoutService, payoutsToCsv, settlementParams } from '../services/payoutService';
// @ts-ignore
import PayoutTable from '../components/PayoutTable';
// @ts-ignore
import SummaryCards from '../components/SummaryCards';
// @ts-ignore
import AdminSettlementDashboardPage from '../pages/AdminSettlementDashboardPage';
// @ts-ignore
import OrganizerPayoutDashboardPage from '../pages/OrganizerPayoutDashboardPage';

const mockedApi = api as unknown as Record<string, ReturnType<typeof vi.fn>>;

const payout = {
  id: 5, organizerId: 9, organizer: { id: 9, displayName: 'Ada Events' },
  payoutAmount: '1200.50', currency: 'NGN', status: 'calculated',
  payoutMethod: 'bank_transfer',
  payoutMethodDetails: { bank_name: 'GTBank', account_number: '0123456789' },
  initiatedBy: 'admin-1', createdAt: '2026-12-01T00:00:00Z',
  calculation: { eventIds: [42] },
};

describe('payoutService contract (/admin/settlements*)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('maps maker, bank last4, event; summary never NaN', () => {
    const mapped = mapPayout(payout);
    expect(mapped).toMatchObject({
      amount: 1200.5, organizer_name: 'Ada Events', event_id: 42,
      initiated_by: 'admin-1', bank_last4: '6789', bank_name: 'GTBank',
    });
    const summary = mapSummary({ total_settled: '10', total_pending: null, payout_counts: {} });
    expect(summary.total_settled).toBe(10);
    expect(summary.total_failed).toBe(0);
    expect(Object.values(summary)).not.toContain(NaN);
  });

  it('builds filter params and calls approve/reject/cancel/retry/generate paths', async () => {
    expect(settlementParams({ status: 'calculated', currency: 'NGN', eventId: '42', page: 2, per_page: 20, search: ' ada ' }))
      .toEqual({ status: 'calculated', currency: 'NGN', event_id: '42', page: 2, per_page: 20, search: 'ada' });

    mockedApi.post.mockResolvedValue({ data: { data: payout } });
    await payoutService.approvePayout(5);
    expect(mockedApi.post).toHaveBeenCalledWith('/admin/settlements/5/approve');
    await payoutService.rejectPayout(5, 'bad bank details');
    expect(mockedApi.post).toHaveBeenCalledWith('/admin/settlements/5/reject', { notes: 'bad bank details' });
    await payoutService.cancelPayout(5, 'duplicate');
    expect(mockedApi.post).toHaveBeenCalledWith('/admin/settlements/5/cancel', { notes: 'duplicate' });
    await payoutService.retryPayout(5);
    expect(mockedApi.post).toHaveBeenCalledWith('/admin/settlements/5/retry');
    await payoutService.generateSettlements({});
    expect(mockedApi.post).toHaveBeenCalledWith('/admin/settlements/generate', {});
  });

  it('exports CSV built from the JSON export endpoint', async () => {
    mockedApi.get.mockResolvedValue({
      data: { filename: 'payouts_export.csv', count: 1, data: [payout] },
    });
    const result = await payoutService.exportPayouts({ status: 'calculated' });
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/settlements/export', {
      params: { per_page: 500, status: 'calculated' },
    });
    expect(result.csv).toContain('id,organizer,event_id,status,currency,amount');
    expect(result.csv).toContain('Ada Events');
    expect(result.csv).toContain('6789');
    expect(result.csv).not.toContain('0123456789');
    expect(payoutsToCsv([{ ...payout, organizer: { displayName: 'A, B' } }])).toContain('"A, B"');
  });
});

describe('PayoutTable maker-checker / cooling-off / bank', () => {
  it('disables approving own payout and shows bank last4 only', () => {
    const onAction = vi.fn();
    render(<PayoutTable payouts={[mapPayout(payout)]} currentUserId="admin-1" onAction={onAction} />);
    expect(screen.getByText(/GTBank ••6789/)).toBeInTheDocument();
    expect(screen.queryByText(/0123456789/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    expect(screen.getByText(/maker-checker/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onAction).toHaveBeenCalledWith('reject', expect.objectContaining({ id: 5 }));
  });

  it('cooling-off disables approve/process with messaging', () => {
    const cooling = mapPayout({
      ...payout, initiatedBy: 'other-admin',
      coolingOffUntil: new Date(Date.now() + 86400000).toISOString(),
    });
    render(<PayoutTable payouts={[cooling]} currentUserId="admin-1" onAction={vi.fn()} />);
    expect(screen.getByText(/Cooling-off until/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
  });

  it('summary cards keep currencies separate with labelled cards', () => {
    const summary = mapSummary({
      currency: 'NGN', total_owed: 5000, total_pending: 5000, total_processed: 0,
      currencies: ['NGN', 'USD'],
      byCurrency: {
        NGN: { currency: 'NGN', total_owed: 5000, total_pending: 5000, total_processed: 0 },
        USD: { currency: 'USD', total_owed: 300, total_pending: 300, total_processed: 2000 },
      },
    });
    expect(summary.byCurrency.USD.total_owed).toBe(300);
    render(<SummaryCards summary={summary} />);
    expect(screen.getByText('Total Owed (USD)')).toBeInTheDocument();
    expect(screen.getByText(/Processed \(USD\)/)).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });

  it('summary cards render admin shape without NaN', () => {
    render(<SummaryCards variant="admin" summary={mapSummary({ total_settled: 100 })} />);
    expect(screen.getByText('Total Settled')).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });
});

describe('AdminSettlementDashboardPage actions + pagination + filters', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('confirm', vi.fn(() => true));
    vi.stubGlobal('prompt', vi.fn(() => 'reason'));
  });

  it('wires approve/generate, currency+event filters, pagination', async () => {
    const row = { ...payout, initiatedBy: 'other-admin' };
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/admin/settlements/summary') {
        return Promise.resolve({ data: { total_settled: 100, total_pending: 5 } });
      }
      if (url === '/admin/settlement-policies') return Promise.resolve({ data: { data: [] } });
      return Promise.resolve({
        data: { data: [row], meta: { current_page: 1, last_page: 2, total: 21, per_page: 20 } },
      });
    });
    mockedApi.post.mockResolvedValue({ data: { data: row } });

    render(<MemoryRouter><AdminSettlementDashboardPage /></MemoryRouter>);
    expect(await screen.findByText('Ada Events')).toBeInTheDocument();
    expect(mockedApi.get).toHaveBeenCalledWith('/admin/settlements', {
      params: { page: 1, per_page: 20 },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/admin/settlements/5/approve'));

    // PRD 265: Manual Payout Trigger modal (blank = all organizers,
    // last completed period) replaces the bare confirm.
    fireEvent.click(screen.getByRole('button', { name: /Manual Payout Trigger/i }));
    expect(screen.getByRole('dialog', { name: 'Manual Payout Trigger' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Trigger payout generation/i }));
    await waitFor(() => expect(mockedApi.post).toHaveBeenCalledWith('/admin/settlements/generate', {}));

    fireEvent.change(screen.getByLabelText('Currency'), { target: { value: 'USD' } });
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/admin/settlements', {
      params: { currency: 'USD', page: 1, per_page: 20 },
    }));
    fireEvent.change(screen.getByLabelText('Event ID'), { target: { value: '42' } });
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/admin/settlements', {
      params: { currency: 'USD', event_id: '42', page: 1, per_page: 20 },
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(mockedApi.get).toHaveBeenCalledWith('/admin/settlements', {
      params: { currency: 'USD', event_id: '42', page: 2, per_page: 20 },
    }));
  });
});


describe('OrganizerPayoutDashboardPage verification + empty states', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows verification CTA when payout-blocked and clear-filters on filtered-empty', async () => {
    mockedApi.get.mockImplementation((url: string) => {
      if (url === '/organizer/payouts/summary') {
        return Promise.resolve({
          data: {
            currency: 'NGN', total_owed: 0,
            verification: {
              verificationStatus: 'unverified', payoutEligible: false,
              reasons: ['phone_not_verified', 'bank_not_verified'],
            },
          },
        });
      }
      return Promise.resolve({ data: { data: [], meta: { current_page: 1, last_page: 1, total: 0, per_page: 20 } } });
    });
    render(<MemoryRouter><OrganizerPayoutDashboardPage /></MemoryRouter>);

    expect(await screen.findByText(/Complete verification to receive payouts/)).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /verification/i })[0])
      .toHaveAttribute('href', '/organizer/verification');
    expect(await screen.findByText('No payouts yet')).toBeInTheDocument();
    // Organizer cards, not admin platform-fee cards (mapSummary
    // zero-fills admin fields, which used to flip the variant).
    expect(screen.getByText('Total Revenue')).toBeInTheDocument();
    expect(screen.queryByText(/Platform Fee/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Payout bank account' }))
      .toHaveAttribute('href', '/organizer/settings/payments');

    fireEvent.click(screen.getByLabelText(/Failed/));
    expect(await screen.findByText('No payouts match these filters')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText('No payouts yet')).toBeInTheDocument();
  });
});

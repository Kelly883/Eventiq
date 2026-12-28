import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
// @ts-ignore JS components
import SummaryCards from '../SummaryCards';
// @ts-ignore
import PayoutTable from '../PayoutTable';
// @ts-ignore
import StatusBadge from '../StatusBadge';
// @ts-ignore
import ExpandablePayoutRow from '../ExpandablePayoutRow';
// @ts-ignore
import FilterBar from '../FilterBar';
// @ts-ignore
import ExportButton from '../ExportButton';
// @ts-ignore
import PayoutMethodDisplay from '../PayoutMethodDisplay';
// @ts-ignore
import { payoutsToPdf, settlementParams } from '../../services/payoutService';

const payout = (over = {}) => ({
  id: 1, organizer_name: 'Amina Events', event_id: 9, amount: 64000, currency: 'NGN',
  status: 'completed', created_at: '2026-12-01T00:00:00Z', payout_method: 'bank_transfer',
  bank_last4: '1234', bank_name: 'GTBank', grossRevenue: 80000, refundsDeducted: 5000,
  platformCommissionPercentage: 10, platformCommissionAmount: 7500, processingFeeAmount: 1000,
  taxWithholdingPercentage: 5, taxWithholdingAmount: 2500, ...over,
});

describe('182 payout components', () => {
  it('summary cards config + trend colours', () => {
    render(<SummaryCards cards={[
      { label: 'Total Revenue', value: 'NGN 1,000', trend: 'up', trendPercentage: 12 },
      { label: 'Pending Payouts', value: '3', trend: 'down', trendPercentage: 4 },
      { label: 'Success Rate', value: '98%', trend: 'neutral' },
    ]} />);
    expect(screen.getByText('Total Revenue')).toBeInTheDocument();
    expect(screen.getByLabelText(/trending up 12%/)).toHaveClass('text-green-600');
    expect(screen.getByLabelText(/trending down 4%/)).toHaveClass('text-red-600');
    expect(screen.getByLabelText(/no change/)).toHaveClass('text-gray-500');
  });
  it('summary cards show labelled skeletons while loading, nothing on error', () => {
    const { rerender } = render(<SummaryCards summary={null} variant="organizer" loading />);
    expect(screen.getByRole('status', { name: /Loading payout summary/ })).toBeInTheDocument();
    for (const label of ['Total Revenue', 'Pending Payout', 'Last Payout', 'Next Payout', 'Processed']) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(screen.queryByText(/Platform Fee/)).not.toBeInTheDocument();
    rerender(<SummaryCards summary={null} variant="organizer" loading={false} />);
    expect(screen.queryByRole('status', { name: /Loading payout summary/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Total Revenue')).not.toBeInTheDocument();
  });
  it.each([
    ['pending', 'bg-amber-100'], ['calculated', 'bg-blue-100'], ['approved', 'bg-green-100'],
    ['processing', 'bg-purple-100'], ['completed', 'bg-gray-100'], ['failed', 'bg-red-100'],
  ])('status badge %s %s + sizes', (status, cls) => {
    const { rerender } = render(<StatusBadge status={status} />);
    expect(screen.getByText(new RegExp(status, 'i'))).toHaveClass(cls);
    rerender(<StatusBadge status={status} size="small" />);
    expect(screen.getByText(new RegExp(status, 'i'))).toHaveClass('text-[10px]');
  });
  it('method display masks to last4', () => {
    render(<><PayoutMethodDisplay payoutMethod="ach" accountLastFour="1234" />
      <PayoutMethodDisplay payoutMethod="wire_transfer" accountLastFour="9999888877775678" /></>);
    expect(screen.getByText('ACH - ****1234')).toBeInTheDocument();
    expect(screen.getByText('Wire Transfer - ****5678')).toBeInTheDocument();
    expect(screen.queryByText(/99998888/)).not.toBeInTheDocument();
  });
  it('table sorts, expands breakdown, empty + loading', () => {
    const onSort = vi.fn(); const onRowExpand = vi.fn();
    const rows = [payout({ id: 1, amount: 100 }), payout({ id: 2, amount: 900, status: 'pending' })];
    const { rerender } = render(<PayoutTable payouts={rows} onSort={onSort} onRowExpand={onRowExpand} />);
    const table = screen.getByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: /Sort by Amount/ }));
    expect(onSort).toHaveBeenCalledWith('amount', 'asc');
    expect(within(table).getAllByText(/^#\d$/).map((e) => e.textContent)).toEqual(['#1', '#2']);
    fireEvent.click(within(table).getByRole('button', { name: /Sort by Amount/ }));
    expect(within(table).getAllByText(/^#\d$/).map((e) => e.textContent)).toEqual(['#2', '#1']);
    fireEvent.click(within(table).getByRole('button', { name: /Expand payout 1/ }));
    expect(onRowExpand).toHaveBeenCalled();
    expect(within(table).getByText(/Ticket sales \(gross\)/)).toBeInTheDocument();
    expect(within(table).getByText(/Refunds applied/)).toBeInTheDocument();
    expect(within(table).getByText(/Commission \(10%\)/)).toBeInTheDocument();
    expect(within(table).getByText(/Tax withholding \(5%\)/)).toBeInTheDocument();
    expect(within(table).getByText(/GTBank · Bank Transfer - \*\*\*\*1234/)).toBeInTheDocument();
    rerender(<PayoutTable payouts={[]} />);
    expect(screen.getByText(/No payouts/)).toBeInTheDocument();
    rerender(<PayoutTable payouts={[]} isLoading />);
    expect(screen.getByRole('status', { name: /Loading payouts/ })).toBeInTheDocument();
  });
  it('expandable row standalone with tier sales', () => {
    render(<table><tbody><ExpandablePayoutRow payout={payout()}
      calculationDetails={{ tierSales: [{ tierName: 'VIP', quantity: 10, amount: 50000 }] }} /></tbody></table>);
    fireEvent.click(screen.getByRole('button', { name: /Expand payout 1/ }));
    expect(screen.getByText(/VIP × 10/)).toBeInTheDocument();
    expect(screen.getByText(/Payout amount/)).toBeInTheDocument();
  });
  it('filter bar multi-status, dates, period, mobile toggle', () => {
    const onFilterChange = vi.fn();
    render(<FilterBar filters={{}} onFilterChange={onFilterChange} />);
    expect(screen.getByRole('button', { name: /^Filters/ })).toBeInTheDocument();
    // Collapsed mobile toggle explains itself instead of sitting
    // alone in an empty-looking box.
    expect(screen.getByText('Status, payout period and dates')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/Pending/));
    expect(onFilterChange).toHaveBeenCalledWith(expect.objectContaining({ statuses: ['pending'], status: 'pending' }));
    fireEvent.change(screen.getByLabelText(/Start date/), { target: { value: '2026-12-01' } });
    expect(onFilterChange).toHaveBeenCalledWith(expect.objectContaining({ start_date: '2026-12-01' }));
    expect(screen.getByLabelText(/Payout period/)).toBeInTheDocument();
    expect(settlementParams({ statuses: ['pending', 'failed'] })).toEqual({ statuses: ['pending', 'failed'] });
    expect(settlementParams({ statuses: ['pending'] })).toEqual({ status: 'pending' });
  });
  it('mobile renders card layout, not table', () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as never;
    try {
      render(<PayoutTable payouts={[payout()]} />);
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
      expect(screen.getByRole('list', { name: 'Payouts' })).toBeInTheDocument();
    } finally { window.matchMedia = original; }
  });
  it('export button format select; pdf builder valid', () => {
    render(<ExportButton payouts={[payout()]} filename="history" />);
    fireEvent.change(screen.getByLabelText(/Export format/), { target: { value: 'pdf' } });
    expect(screen.getByRole('button', { name: /Export PDF/ })).toBeInTheDocument();
    const pdf = payoutsToPdf([payout()]);
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain('%%EOF');
    expect(pdf).toContain('Amina Events');
  });
});

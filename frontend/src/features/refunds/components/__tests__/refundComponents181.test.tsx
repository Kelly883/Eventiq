import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
// @ts-ignore JS components
import RefundStatusBadge from '../RefundStatusBadge';
// @ts-ignore
import RefundMethodBadge from '../RefundMethodBadge';
// @ts-ignore
import RefundTimeline from '../RefundTimeline';
// @ts-ignore
import RefundCalculationCard from '../RefundCalculationCard';
// @ts-ignore
import RefundPolicyInfoCard from '../RefundPolicyInfoCard';
// @ts-ignore
import RefundReasonSelect from '../RefundReasonSelect';
// @ts-ignore
import RefundMethodRadioGroup from '../RefundMethodRadioGroup';
// @ts-ignore
import RefundHistoryList from '../RefundHistoryList';
// @ts-ignore
import AdminRefundTable from '../AdminRefundTable';
// @ts-ignore
import AdminMetricCard from '../AdminMetricCard';
// @ts-ignore
import AppealModal from '../AppealModal';
// @ts-ignore
import RefundFilterBar from '../RefundFilterBar';
// @ts-ignore
import { validateAdminRefundFilters } from '../../services/refundService';

describe('181 refund components', () => {
  it.each([
    ['pending', 'bg-amber-100'], ['approved', 'bg-green-100'], ['rejected', 'bg-red-100'],
    ['processing', 'bg-blue-100'], ['completed', 'bg-gray-100'], ['failed', 'bg-gray-100'],
  ])('badge %s is %s', (status, cls) => {
    render(<RefundStatusBadge status={status} />);
    expect(screen.getByText(new RegExp(status, 'i'))).toHaveClass(cls);
  });
  it('method badge labels', () => {
    render(<><RefundMethodBadge method="original_payment_method" /><RefundMethodBadge method="store_credit" /></>);
    expect(screen.getByText('Original Card')).toBeInTheDocument();
    expect(screen.getByText('Store Credit')).toBeInTheDocument();
  });
  it('timeline stages + current + rejected', () => {
    const { rerender } = render(<RefundTimeline refund={{ status: 'processing', createdAt: '2026-12-01T00:00:00Z', approvedAt: '2026-12-02T00:00:00Z' }} />);
    for (const l of ['Submitted', 'Under review', 'Approved', 'Processing', 'Completed']) expect(screen.getByText(l)).toBeInTheDocument();
    expect(screen.getByText('Processing').closest('li')).toHaveAttribute('aria-current', 'step');
    rerender(<RefundTimeline refund={{ status: 'rejected', createdAt: '2026-12-01T00:00:00Z' }} />);
    expect(screen.getByText('Rejected')).toBeInTheDocument();
  });
  it('calculation card math + sticky mobile', () => {
    const { container } = render(<RefundCalculationCard originalAmount={80} refundPercentage={80} refundMethod="store_credit" currency="USD" />);
    expect(screen.getByText(/64/)).toBeInTheDocument();
    expect(screen.getByText('80%')).toBeInTheDocument();
    expect(screen.getByText('Store Credit')).toBeInTheDocument();
    expect(container.querySelector('section')).toHaveClass('sticky');
  });
  it('policy card details + null fallback', () => {
    const { rerender } = render(<RefundPolicyInfoCard policy={{ refundWindowDays: 14, refundPercentageBeforeEvent: '80', refundPercentageAfterEventStart: '50', allowRefundsAfterEventStart: true, processingTimeBusinessDays: 5, cancellationPolicy: 'No-shows forfeit.' }} />);
    expect(screen.getByText('14 days')).toBeInTheDocument();
    expect(screen.getByText('80% refund')).toBeInTheDocument();
    expect(screen.getByText('5 business days')).toBeInTheDocument();
    expect(screen.getByText(/No-shows/)).toBeInTheDocument();
    rerender(<RefundPolicyInfoCard policy={null} />);
    expect(screen.getByText(/organizer/)).toBeInTheDocument();
  });
  it('reason select restricts to allowed + describes', () => {
    const onChange = vi.fn();
    render(<RefundReasonSelect reasons={['event_cancelled', 'other']} value="" onChange={onChange} />);
    expect(screen.getByRole('option', { name: 'Event was cancelled' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Duplicate purchase' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Refund Reason/), { target: { value: 'other' } });
    expect(onChange).toHaveBeenCalledWith('other');
  });
  it('method radio group restricts + describes', () => {
    const onChange = vi.fn();
    render(<RefundMethodRadioGroup methods={['store_credit']} value="store_credit" onChange={onChange} />);
    expect(screen.getByRole('radio', { name: /Store Credit/ })).toBeChecked();
    expect(screen.queryByRole('radio', { name: /Original Card/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Credit to your/)).toBeInTheDocument();
  });
  it('history list with actor + empty', () => {
    const { rerender } = render(<RefundHistoryList entries={[{ label: 'Approved', date: '2026-12-02T00:00:00Z', actor: 'admin@x.test' }]} />);
    expect(screen.getByText(/admin@x.test/)).toBeInTheDocument();
    rerender(<RefundHistoryList entries={[]} />);
    expect(screen.getByText(/No status changes/)).toBeInTheDocument();
  });
  it('admin table sorts, expands, gates actions', () => {
    const rows = [
      { refundRequestId: 'r1', referenceNumber: 'REF-1', ticketId: 't1', status: 'pending', currency: 'NGN', refundAmount: '50', reason: 'other', refundMethod: 'store_credit', createdAt: '2026-12-01T00:00:00Z', user: { name: 'A', email: 'a@x.test' }, ticket: { event: { title: 'Bravo' } }, explanation: 'why' },
      { refundRequestId: 'r2', referenceNumber: 'REF-2', ticketId: 't2', status: 'completed', currency: 'NGN', refundAmount: '900', reason: 'other', refundMethod: 'original_payment_method', createdAt: '2026-12-03T00:00:00Z', user: { name: 'B', email: 'b@x.test' }, ticket: { event: { title: 'Alpha' } } },
    ];
    const onSort = vi.fn();
    render(<AdminRefundTable refunds={rows} onApprove={vi.fn()} onReject={vi.fn()} onView={vi.fn()} onSort={onSort} />);
    expect(screen.getByText('a@x.test')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Approve' })).toHaveLength(1);
    // PRD 236: sorting is server-side; header click reports the
    // whitelisted column + direction, rows render as supplied.
    fireEvent.click(screen.getByRole('button', { name: /Sort by Refund amount/ }));
    expect(onSort).toHaveBeenCalledWith('refund_amount', 'desc');
    expect(screen.getAllByText(/REF-/).map((e) => e.textContent)).toEqual(['REF-1', 'REF-2']);
    fireEvent.click(screen.getByRole('button', { name: /Expand refund REF-1/ }));
    expect(screen.getByText('why')).toBeInTheDocument();
    expect(screen.getByText('Store Credit')).toBeInTheDocument();
  });
  it('metric card trend', () => {
    render(<AdminMetricCard name="Pending Refunds" value="24" trend="up" trendPercentage={12} />);
    expect(screen.getByText('24')).toBeInTheDocument();
    expect(screen.getByLabelText(/trending up 12%/)).toBeInTheDocument();
  });
  it('appeal modal counter, esc, submit gating', () => {
    const onClose = vi.fn(); const onSubmit = vi.fn();
    const { rerender } = render(<AppealModal isOpen onClose={onClose} onSubmit={onSubmit} reason="please" setReason={vi.fn()} />);
    expect(screen.getByText('6/1000')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
    rerender(<AppealModal isOpen onClose={onClose} onSubmit={onSubmit} reason="  " setReason={vi.fn()} submitting />);
    expect(screen.getByRole('button', { name: /Submitting/ })).toBeDisabled();
  });
  it('filter bar all filters + clear; validation cross-field', () => {
    const setFilters = vi.fn();
    render(<RefundFilterBar filters={{ status: '', eventId: '', search: '', reason: '', dateFrom: '', dateTo: '', amountMin: '', amountMax: '' }} setFilters={setFilters} errors={{}} />);
    for (const l of [/Status/, /Event ID/, /Reason/, /Search/, /Submitted from/, /Submitted to/, /Min amount/, /Max amount/])
      expect(screen.getByLabelText(l)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear Filters/ }));
    expect(setFilters).toHaveBeenCalledWith(expect.objectContaining({ reason: '', dateFrom: '', amountMax: '' }));
    expect(validateAdminRefundFilters({ dateFrom: '2026-12-10', dateTo: '2026-12-01' }).dateTo).toBeTruthy();
    expect(validateAdminRefundFilters({ amountMin: '100', amountMax: '50' }).amountMax).toBeTruthy();
    expect(validateAdminRefundFilters({ reason: 'bogus' }).reason).toBeTruthy();
    expect(validateAdminRefundFilters({ reason: 'other', dateFrom: '2026-12-01', dateTo: '2026-12-10', amountMin: '1', amountMax: '9' })).toEqual({});
  });
});

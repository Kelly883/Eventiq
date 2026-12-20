import React from 'react';
import { formatCurrency } from '../../../lib/currencyUtils';
import { refundBreakdown } from '../utils/refundCalculator';
import { REFUND_METHOD_LABELS } from './RefundMethodBadge';
/** Accepts PRD props {originalAmount, refundPercentage, refundMethod}
 *  or legacy {ticketPrice, policy, eventStarted}. Sticky on mobile. */
const RefundCalculationCard = ({ originalAmount, refundPercentage, refundMethod, ticketPrice, policy, currency = 'NGN', eventStarted = false }) => {
  let b;
  if (originalAmount != null) {
    const original = Math.max(0, Number(originalAmount) || 0);
    const pct = Math.min(100, Math.max(0, Number(refundPercentage ?? 100) || 0));
    const refund = Math.round(original * pct) / 100;
    b = { original, refund, retained: Math.round((original - refund) * 100) / 100, percentage: pct };
  } else b = refundBreakdown(ticketPrice, policy, { eventStarted });
  return (<section aria-label="Refund calculation" className="sticky bottom-0 z-10 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:static sm:shadow-none">
    <h3 className="font-semibold text-slate-900">Estimated refund</h3>
    <dl className="mt-3 space-y-2 text-sm">
      <div className="flex justify-between"><dt>Original Price</dt><dd>{formatCurrency(b.original, currency)}</dd></div>
      <div className="flex justify-between"><dt>Refund Percentage</dt><dd>{b.percentage}%</dd></div>
      <div className="flex justify-between"><dt>Refund Amount</dt><dd className="font-semibold">{formatCurrency(b.refund, currency)}</dd></div>
      <div className="flex justify-between text-slate-500"><dt>Retained</dt><dd>{formatCurrency(b.retained, currency)}</dd></div>
      {refundMethod && <div className="flex justify-between text-slate-500"><dt>Method</dt><dd>{REFUND_METHOD_LABELS[refundMethod] ?? refundMethod}</dd></div>}
    </dl><p className="mt-2 text-xs text-slate-500">Final amount is confirmed by the server.</p></section>);
};
export default RefundCalculationCard;

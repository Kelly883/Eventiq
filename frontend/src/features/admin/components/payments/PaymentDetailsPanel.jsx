import React from 'react';
import { formatMoney, humanStatus, humanMethod, humanGateway, relativeTime } from './paymentFormat';
import { StatusBadge } from '../common/StatusBadge';
import { maskEmail } from '../../utils/csv';

export const PaymentDetailsPanel = ({ payment, loading }) => {
  if (loading && !payment) return <div className="animate-pulse h-40 bg-slate-100 rounded-2xl" role="status" aria-label="Loading payment details" />;
  if (!payment) return (
    <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-4 text-sm text-slate-500">
      <span className="block font-semibold text-slate-900">Payment details</span>
      <span className="mt-1 block">Select a payment to see its amount, fees, gateway and refund state.</span>
    </div>
  );
  const currency = payment.currency ?? 'NGN';
  const rows = [
    ['Reference', payment.gatewayReference ?? payment.id],
    ['Order', payment.orderId],
    ['Buyer', payment.buyerEmail ? maskEmail(payment.buyerEmail) : null],
    ['Currency', currency],
    ['Fees', payment.fees != null ? formatMoney(payment.fees, currency) : null],
    ['Net', payment.netAmount != null ? formatMoney(payment.netAmount, currency) : null],
    ['Method', humanMethod(payment.paymentMethod)],
    ['Gateway', humanGateway(payment.gateway)],
    ['Gateway response', payment.gatewayResponseCode],
    ['Paid at', payment.paidAt ? `${relativeTime(payment.paidAt)} · ${new Date(payment.paidAt).toLocaleString()}` : null],
    ['Refunded', payment.refundedAmount != null && Number(payment.refundedAmount) > 0 ? formatMoney(payment.refundedAmount, currency) : null],
    ['Refund reason', payment.refundReason ? humanStatus(payment.refundReason) : null],
  ];
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-semibold text-slate-900">Payment details</div>
        <StatusBadge status={payment.status} label={humanStatus(payment.status)} />
      </div>
      <div className="mt-2 text-2xl font-extrabold tabular-nums tracking-tight text-slate-900">
        {formatMoney(payment.amount, currency)}
      </div>
      {payment.pendingRefundRequestId && (
        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900" role="alert">
          <span className="font-semibold">Pending refund: </span>
          {formatMoney(payment.pendingRefundAmount ?? payment.amount, payment.pendingRefundCurrency ?? currency)}
          {payment.pendingRefundReason ? ` — ${humanStatus(payment.pendingRefundReason)}` : ''}
          {(payment.pendingRefundCount ?? 1) > 1 ? ` (${payment.pendingRefundCount} pending requests)` : ''}
        </div>
      )}
      <dl className="mt-3 divide-y divide-slate-100 text-sm">
        {rows.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-1.5">
            <dt className="shrink-0 text-slate-500">{label}</dt>
            <dd className="text-right font-medium tabular-nums text-slate-900 break-all">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
};

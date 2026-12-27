import React from 'react';
import { formatMoney, humanStatus } from './paymentFormat';

export const PaymentDetailsPanel = ({ payment, loading }) => {
  if (loading && !payment) return <div className="animate-pulse h-40 bg-gray-100 rounded" />;
  if (!payment) return <div className="text-sm text-gray-500">Select a payment</div>;
  const currency = payment.currency ?? 'NGN';
  const rows = [
    ['Reference', payment.gatewayReference ?? payment.id],
    ['Order', payment.orderId],
    ['Buyer', payment.buyerEmail],
    ['Amount', formatMoney(payment.amount, currency)],
    ['Currency', currency],
    ['Fees', payment.fees != null ? formatMoney(payment.fees, currency) : null],
    ['Net', payment.netAmount != null ? formatMoney(payment.netAmount, currency) : null],
    ['Method', payment.paymentMethod],
    ['Gateway', payment.gateway],
    ['Status', humanStatus(payment.status)],
    ['Gateway response', payment.gatewayResponseCode],
    ['Paid at', payment.paidAt ? new Date(payment.paidAt).toLocaleString() : null],
    ['Refunded', payment.refundedAmount != null ? formatMoney(payment.refundedAmount, currency) : null],
    ['Refund reason', payment.refundReason],
    ['Pending refund', payment.pendingRefundRequestId
      ? `${formatMoney(payment.pendingRefundAmount ?? payment.amount, payment.pendingRefundCurrency ?? currency)}${payment.pendingRefundReason ? ` — ${humanStatus(payment.pendingRefundReason)}` : ''}${(payment.pendingRefundCount ?? 1) > 1 ? ` (${payment.pendingRefundCount} pending requests)` : ''}`
      : null],
  ];
  return (
    <div className="p-4 border rounded">
      <div className="font-semibold text-gray-900">Payment details</div>
      <dl className="mt-2 space-y-1 text-sm">
        {rows.filter(([, v]) => v !== null && v !== undefined && v !== '').map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="text-gray-500">{label}</dt>
            <dd className="text-gray-900 text-right break-all">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
};

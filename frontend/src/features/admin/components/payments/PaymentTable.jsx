import React from 'react';
import { StatusBadge } from '../common/StatusBadge';

export const PaymentTable = ({ loading, payments, onRowClick }) => {
  if (loading && !(payments || []).length) return <div className="animate-pulse h-48 bg-gray-100 rounded" />;
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="text-left text-gray-500 border-b">
          <th className="py-2 px-2">Reference</th>
          <th className="py-2 px-2">Buyer</th>
          <th className="py-2 px-2">Amount</th>
          <th className="py-2 px-2">Method</th>
          <th className="py-2 px-2">Gateway</th>
          <th className="py-2 px-2">Status</th>
          <th className="py-2 px-2">Date</th>
        </tr>
      </thead>
      <tbody>
        {(payments || []).length === 0 ? (
          <tr><td colSpan={7} className="py-6 px-2 text-gray-500">No payments</td></tr>
        ) : (
          payments.map((p) => (
            <tr key={p.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => onRowClick?.(p)}>
              <td className="py-2 px-2 font-medium text-gray-900">{p.gatewayReference ?? p.id}</td>
              <td className="py-2 px-2 text-gray-600">{p.buyerEmail ?? '—'}</td>
              <td className="py-2 px-2 text-gray-600">{p.currency} {p.amount}</td>
              <td className="py-2 px-2 text-gray-600">{p.paymentMethod ?? '—'}</td>
              <td className="py-2 px-2 text-gray-600">{p.gateway ?? '—'}</td>
              <td className="py-2 px-2"><StatusBadge status={p.status} /></td>
              <td className="py-2 px-2 text-gray-600">{p.timestamp ? new Date(p.timestamp).toLocaleString() : '—'}</td>
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
};

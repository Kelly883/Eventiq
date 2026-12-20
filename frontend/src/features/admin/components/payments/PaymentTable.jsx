import React from 'react';
import { StatusBadge } from '../common/StatusBadge';

export const PaymentTable = ({ loading, payments, onRowClick }) => {
  if (loading && !(payments || []).length) return <div className="animate-pulse h-48 bg-gray-100 rounded" role="status" aria-label="Loading payments" />;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm" aria-label="Payments">
      <thead>
        <tr className="text-left text-gray-500 border-b">
          <th scope="col" className="py-2 px-2">Reference</th>
          <th scope="col" className="py-2 px-2">Buyer</th>
          <th scope="col" className="py-2 px-2">Amount</th>
          <th scope="col" className="py-2 px-2">Method</th>
          <th scope="col" className="py-2 px-2">Gateway</th>
          <th scope="col" className="py-2 px-2">Status</th>
          <th scope="col" className="py-2 px-2">Date</th>
          <th scope="col" className="py-2 px-2"><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {(payments || []).length === 0 ? (
          <tr><td colSpan={8} className="py-6 px-2 text-gray-500">No payments found</td></tr>
        ) : (
          payments.map((p) => (
            <tr key={p.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => onRowClick?.(p)}>
              <td className="py-2 px-2 font-medium text-gray-900"><button type="button" className="min-h-[44px] text-left underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2" aria-label={`View payment ${p.gatewayReference ?? p.id}`} onClick={(e) => { e.stopPropagation(); onRowClick?.(p); }}>{p.gatewayReference ?? p.id}</button></td>
              <td className="py-2 px-2 text-gray-600">{p.buyerEmail ?? '—'}</td>
              <td className="py-2 px-2 text-gray-600">{p.currency} {p.amount}</td>
              <td className="py-2 px-2 text-gray-600">{p.paymentMethod ?? '—'}</td>
              <td className="py-2 px-2 text-gray-600">{p.gateway ?? '—'}</td>
              <td className="py-2 px-2"><StatusBadge status={p.status} /></td>
              <td className="py-2 px-2 text-gray-600">{p.timestamp ? new Date(p.timestamp).toLocaleString() : '—'}</td>
            <td className="py-2 px-2"><button type="button" className="min-h-[44px] underline" onClick={(e) => { e.stopPropagation(); onRowClick?.(p); }}>View Order</button></td>
            </tr>
          ))
        )}
      </tbody>
    </table></div>
  );
};

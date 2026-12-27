import React from 'react';
import { StatusBadge } from '../common/StatusBadge';
import { formatMoney, humanStatus } from './paymentFormat';

const SORTABLE = [
  { label: 'Reference', sortKey: null },
  { label: 'Buyer', sortKey: null },
  { label: 'Amount', sortKey: 'amount' },
  { label: 'Method', sortKey: null },
  { label: 'Gateway', sortKey: null },
  { label: 'Status', sortKey: 'status' },
  { label: 'Date', sortKey: 'created_at' },
];

export const PaymentTable = ({ loading, payments, onRowClick, sortBy = '', sortOrder = '', onSort = null, onRefund = null, refundingId = null, error = null, hasFilters = false, onClearFilters = null }) => {
  if (loading && !(payments || []).length) return <div className="animate-pulse h-48 bg-gray-100 rounded" role="status" aria-label="Loading payments" />;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-sm" aria-label="Payments">
      <thead>
        <tr className="text-left text-gray-500 border-b">
          {SORTABLE.map((col) => (
            <th key={col.label} scope="col" className="py-2 px-2"
              aria-sort={col.sortKey && sortBy === col.sortKey ? (sortOrder === 'asc' ? 'ascending' : 'descending') : undefined}>
              {col.sortKey && onSort ? (
                <button type="button" aria-label={`Sort by ${col.label}`}
                  className="min-h-[44px] hover:text-gray-900 sm:min-h-0"
                  onClick={() => onSort(col.sortKey, sortBy === col.sortKey && sortOrder !== 'asc' ? 'asc' : 'desc')}>
                  {col.label}{sortBy === col.sortKey ? (sortOrder === 'asc' ? ' ↑' : ' ↓') : ''}
                </button>
              ) : col.label}
            </th>
          ))}
          <th scope="col" className="py-2 px-2"><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {(payments || []).length === 0 ? (
          <tr><td colSpan={8} className="py-6 px-2 text-gray-500">
            {error ? (
              <span role="alert">Payments could not be loaded. Use Retry above — this is not an empty result.</span>
            ) : hasFilters ? (
              <>No payments match these filters.{' '}
                {onClearFilters && (
                  <button type="button" className="min-h-[44px] underline" onClick={onClearFilters}>Clear filters</button>
                )}
              </>
            ) : 'No payments found'}
          </td></tr>
        ) : (
          payments.map((p) => (
            <tr key={p.id} className="border-b hover:bg-gray-50 cursor-pointer" onClick={() => onRowClick?.(p)}>
              <td className="py-2 px-2 font-medium text-gray-900"><button type="button" className="min-h-[44px] text-left underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2" aria-label={`View payment ${p.gatewayReference ?? p.id}`} onClick={(e) => { e.stopPropagation(); onRowClick?.(p); }}>{p.gatewayReference ?? p.id}</button></td>
              <td className="py-2 px-2 text-gray-600">{p.buyerEmail ?? '—'}</td>
              <td className="py-2 px-2 text-gray-600">{formatMoney(p.amount, p.currency)}</td>
              <td className="py-2 px-2 text-gray-600">{p.paymentMethod ?? '—'}</td>
              <td className="py-2 px-2 text-gray-600">{p.gateway ?? '—'}</td>
              <td className="py-2 px-2"><StatusBadge status={p.status} label={humanStatus(p.status)} /></td>
              <td className="py-2 px-2 text-gray-600">{p.timestamp ? new Date(p.timestamp).toLocaleString() : '—'}</td>
            <td className="py-2 px-2">
              <button type="button" aria-label={`View order for payment ${p.gatewayReference ?? p.id}`} className="min-h-[44px] underline" onClick={(e) => { e.stopPropagation(); onRowClick?.(p); }}>View Order</button>
              {p.pendingRefundRequestId && onRefund && (
                <button type="button" disabled={refundingId === p.id}
                  aria-label={`Refund payment ${p.gatewayReference ?? p.id}`}
                  className="ml-2 min-h-[44px] rounded bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  onClick={(e) => { e.stopPropagation(); onRefund(p); }}>
                  {refundingId === p.id ? 'Refunding…' : 'Refund Payment'}
                </button>
              )}
            </td>
            </tr>
          ))
        )}
      </tbody>
    </table></div>
  );
};

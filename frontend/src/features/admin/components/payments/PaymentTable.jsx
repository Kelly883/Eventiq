import React from 'react';
import { StatusBadge } from '../common/StatusBadge';
import { formatMoney, humanStatus, humanMethod, humanGateway, relativeTime } from './paymentFormat';
import { maskEmail } from '../../utils/csv';

const SORTABLE = [
  { label: 'Reference', sortKey: null },
  { label: 'Buyer', sortKey: null },
  { label: 'Amount', sortKey: 'amount' },
  { label: 'Method', sortKey: null, hideSmall: true },
  { label: 'Gateway', sortKey: null, hideSmall: true },
  { label: 'Status', sortKey: 'status' },
  { label: 'Date', sortKey: 'created_at' },
];

export const PaymentTable = ({ loading, payments, onRowClick, sortBy = '', sortOrder = '', onSort = null, onRefund = null, refundingId = null, error = null, hasFilters = false, onClearFilters = null, selectedId = null }) => {
  if (loading && !(payments || []).length) return <div className="animate-pulse h-48 bg-slate-100 rounded-2xl" role="status" aria-label="Loading payments" />;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[560px] text-sm" aria-label="Payments">
      <thead>
        <tr className="text-left text-xs uppercase tracking-wide text-slate-500 border-b border-slate-200">
          {SORTABLE.map((col) => (
            <th key={col.label} scope="col" className={`py-2 px-2 ${col.hideSmall ? 'hidden md:table-cell' : ''}`}
              aria-sort={col.sortKey && sortBy === col.sortKey ? (sortOrder === 'asc' ? 'ascending' : 'descending') : undefined}>
              {col.sortKey && onSort ? (
                <button type="button" aria-label={`Sort by ${col.label}`}
                  className="min-h-[44px] hover:text-slate-900"
                  onClick={() => onSort(col.sortKey, sortBy === col.sortKey && sortOrder === 'asc' ? 'desc' : 'asc')}>
                  {col.label}{sortBy === col.sortKey ? (sortOrder === 'asc' ? ' ↑' : ' ↓') : ''}
                </button>
              ) : col.label}
            </th>
          ))}
          <th scope="col" className="sticky right-0 bg-white py-2 px-2 shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.25)]"><span className="sr-only">Actions</span></th>
        </tr>
      </thead>
      <tbody>
        {(payments || []).length === 0 ? (
          <tr><td colSpan={8} className="py-10 px-2 text-center">
            {error ? (
              <span role="alert" className="text-red-800">Payments could not be loaded. Use Retry above — this is not an empty result.</span>
            ) : hasFilters ? (
              <>
                <span className="block font-semibold text-slate-900">No payments match these filters</span>
                <span className="mt-1 block text-slate-500">Try widening the date range or clearing a filter.</span>
                {onClearFilters && (
                  <button type="button" className="mt-2 min-h-[44px] rounded-xl px-3 font-semibold text-indigo-700 hover:bg-indigo-50" onClick={onClearFilters}>Clear filters</button>
                )}
              </>
            ) : (
              <>
                <span className="block font-semibold text-slate-900">No payments yet</span>
                <span className="mt-1 block text-slate-500">Payments will appear here once buyers start checking out.</span>
              </>
            )}
          </td></tr>
        ) : (
          payments.map((p) => (
            <tr key={p.id} aria-selected={selectedId === p.id || undefined}
              className={`border-b border-slate-100 hover:bg-indigo-50/50 cursor-pointer ${selectedId === p.id ? 'bg-indigo-50' : ''}`}
              onClick={() => onRowClick?.(p)}>
              <td className="py-2 px-2 font-medium text-slate-900">
                <button type="button" className="min-h-[44px] max-w-[180px] truncate text-left underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2" aria-label={`View payment ${p.gatewayReference ?? p.id}`} onClick={(e) => { e.stopPropagation(); onRowClick?.(p); }}>{p.gatewayReference ?? p.id}</button>
                {p.pendingRefundRequestId && (
                  <span className="mt-0.5 block w-fit rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">
                    Refund pending {formatMoney(p.pendingRefundAmount ?? p.amount, p.pendingRefundCurrency ?? p.currency)}
                  </span>
                )}
              </td>
              <td className="py-2 px-2 text-slate-600">{(p.buyerEmail ?? p.customerEmail ?? p.email) ? maskEmail(p.buyerEmail ?? p.customerEmail ?? p.email) : '—'}</td>
              <td className="py-2 px-2 font-semibold tabular-nums text-slate-900">
                {formatMoney(p.amount, p.currency)}
                {Number(p.refundedAmount) > 0 && (
                  <span className="block text-xs font-medium text-blue-700">refunded {formatMoney(p.refundedAmount, p.currency)}</span>
                )}
              </td>
              <td className="hidden py-2 px-2 text-slate-600 md:table-cell">{humanMethod(p.paymentMethod ?? p.paymentChannel ?? p.channel)}</td>
              <td className="hidden py-2 px-2 text-slate-600 md:table-cell">{humanGateway(p.gateway)}</td>
              <td className="py-2 px-2"><StatusBadge status={p.status} label={humanStatus(p.status)} /></td>
              <td className="py-2 px-2 text-slate-600">
                {p.timestamp ? (
                  <time dateTime={p.timestamp} title={new Date(p.timestamp).toLocaleString()}>
                    <span className="font-medium text-slate-900">{relativeTime(p.timestamp)}</span>
                    <span className="block text-xs text-slate-500">{new Date(p.timestamp).toLocaleString()}</span>
                  </time>
                ) : '—'}
              </td>
            <td className="sticky right-0 bg-white py-2 px-2 shadow-[-8px_0_8px_-8px_rgba(15,23,42,0.25)]">
              <div className="flex flex-nowrap items-center gap-1">
              <button type="button" aria-label={`View order for payment ${p.gatewayReference ?? p.id}`} className="min-h-[44px] rounded-xl px-2 font-semibold text-indigo-700 hover:bg-indigo-50" onClick={(e) => { e.stopPropagation(); onRowClick?.(p); }}>View Order</button>
              {p.pendingRefundRequestId && onRefund && (
                <button type="button" disabled={refundingId === p.id}
                  aria-label={`Refund payment ${p.gatewayReference ?? p.id}`}
                  className="min-h-[44px] rounded-xl bg-red-600 px-3 py-1 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                  onClick={(e) => { e.stopPropagation(); onRefund(p); }}>
                  {refundingId === p.id ? 'Refunding…' : 'Refund Payment'}
                </button>
              )}
              </div>
            </td>
            </tr>
          ))
        )}
      </tbody>
    </table></div>
  );
};

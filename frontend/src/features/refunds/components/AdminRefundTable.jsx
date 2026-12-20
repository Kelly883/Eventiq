import React, { useMemo, useState } from 'react';
import RefundStatusBadge from './RefundStatusBadge';
import RefundMethodBadge from './RefundMethodBadge';
import { formatRefundReason } from '../utils/statusFormatter';
const fmtDate = (v) => (v ? new Date(v).toLocaleDateString() : '—');
const COLUMNS = [
  { key: 'ticketId', label: 'Ticket ID', value: (r) => r.ticketId ?? '' },
  { key: 'event', label: 'Event', value: (r) => r.ticket?.event?.title ?? r.event?.title ?? (r.eventId ?? '') },
  { key: 'buyer', label: 'Buyer email', value: (r) => r.user?.email ?? r.guestEmail ?? r.user?.name ?? '' },
  { key: 'amount', label: 'Refund amount', value: (r) => Number(r.refundAmount) || 0 },
  { key: 'reason', label: 'Reason', value: (r) => r.reason ?? '' },
  { key: 'status', label: 'Status', value: (r) => r.status ?? '' },
  { key: 'submitted', label: 'Submitted', value: (r) => r.createdAt ?? '' },
];
/** Sortable (client-side within the loaded page) + expandable rows.
 *  Actions status-gated to backend rules: approve/reject pending, retry failed. */
const AdminRefundTable = ({ refunds = [], onApprove, onReject, onRetry, onView, actingId, selectedIds = null, onToggleSelect = null }) => {
  const [sort, setSort] = useState({ key: null, dir: 1 });
  const [expanded, setExpanded] = useState(null);
  const rows = useMemo(() => {
    if (!sort.key) return refunds;
    const col = COLUMNS.find((c) => c.key === sort.key);
    return [...refunds].sort((a, b) => {
      const [x, y] = [col.value(a), col.value(b)];
      return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.dir;
    });
  }, [refunds, sort]);
  if (!refunds.length) return (
    <div className="rounded-lg border border-slate-200 p-8 text-center text-sm text-slate-500">No refund requests match these filters.</div>);
  const toggleSort = (key) => setSort((s) => ({ key, dir: s.key === key ? -s.dir : 1 }));
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="min-w-full">
        <thead><tr>
          {onToggleSelect && <th className="border-b border-slate-200 p-3"><span className="sr-only">Select for bulk action</span></th>}
          <th className="border-b border-slate-200 p-3"><span className="sr-only">Expand</span></th>
          {COLUMNS.map((c) => (
            <th key={c.key} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}
              className="border-b border-slate-200 p-3 text-left text-xs font-medium text-slate-600">
              <button type="button" onClick={() => toggleSort(c.key)} className="inline-flex min-h-[44px] items-center gap-1 hover:text-slate-900 sm:min-h-0"
                aria-label={`Sort by ${c.label}`}>
                {c.label}{sort.key === c.key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
              </button>
            </th>))}
          <th className="border-b border-slate-200 p-3 text-left text-xs font-medium text-slate-600">Actions</th>
        </tr></thead>
        <tbody>
          {rows.map((refund) => {
            const busy = actingId === refund.refundRequestId;
            const open = expanded === refund.refundRequestId;
            const buyer = refund.user?.name ?? refund.userName ?? null;
            const email = refund.user?.email ?? refund.guestEmail ?? null;
            return (
              <React.Fragment key={refund.refundRequestId}>
              <tr className="border-b border-slate-100 hover:bg-slate-50">
                {onToggleSelect && (
                  <td className="p-3">
                    <input type="checkbox" aria-label={`Select refund ${refund.referenceNumber || refund.refundRequestId} for bulk action`}
                      disabled={refund.status !== 'pending'}
                      checked={Boolean(selectedIds?.has(refund.refundRequestId))}
                      onChange={() => onToggleSelect(refund)} className="h-4 w-4 accent-indigo-600" />
                  </td>)}
                <td className="p-3">
                  <button type="button" aria-expanded={open} aria-label={`${open ? 'Collapse' : 'Expand'} refund ${refund.referenceNumber || refund.refundRequestId}`}
                    onClick={() => setExpanded(open ? null : refund.refundRequestId)}
                    className="min-h-[44px] min-w-[44px] rounded bg-slate-100 px-2 text-xs sm:min-h-0 sm:min-w-0">{open ? '−' : '+'}</button>
                </td>
                <td className="p-3 text-sm" title={refund.refundRequestId}>{refund.ticketId ?? '—'}<span className="block text-xs text-slate-500">{refund.referenceNumber || refund.refundRequestId}</span></td>
                <td className="p-3 text-sm">{refund.ticket?.event?.title ?? refund.event?.title ?? (refund.eventId != null ? `#${refund.eventId}` : '—')}</td>
                <td className="p-3 text-sm">{email ?? buyer ?? '—'}{buyer && email && <span className="block text-xs text-slate-500">{buyer}</span>}</td>
                <td className="p-3 text-sm font-medium">{refund.formattedRefundAmount || `${refund.currency} ${refund.refundAmount}`}</td>
                <td className="p-3 text-sm">{formatRefundReason(refund.reason)}</td>
                <td className="p-3 text-sm"><RefundStatusBadge status={refund.status} label={refund.statusLabel} /></td>
                <td className="p-3 text-sm">{fmtDate(refund.createdAt)}</td>
                <td className="p-3 text-sm"><div className="flex flex-wrap gap-2">
                  {onView && <button type="button" onClick={() => onView(refund)} className="rounded bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200">View</button>}
                  {refund.status === 'pending' && (<>
                    <button type="button" disabled={busy} onClick={() => onApprove?.(refund)} className="rounded bg-green-600 px-2 py-1 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50">{busy ? 'Working…' : 'Approve'}</button>
                    <button type="button" disabled={busy} onClick={() => onReject?.(refund)} className="rounded bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50">Reject</button></>)}
                  {refund.status === 'failed' && (
                    <button type="button" disabled={busy} onClick={() => onRetry?.(refund)} className="rounded bg-indigo-600 px-2 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50">{busy ? 'Working…' : 'Retry'}</button>)}
                </div></td>
              </tr>
              {open && (
                <tr className="border-b border-slate-100 bg-slate-50"><td colSpan={onToggleSelect ? 10 : 9} className="p-4 text-sm">
                  <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <div><dt className="font-medium text-slate-600">Method</dt><dd><RefundMethodBadge method={refund.refundMethod} /></dd></div>
                    <div><dt className="font-medium text-slate-600">Original amount</dt><dd>{refund.currency} {refund.originalAmount ?? '—'} ({refund.refundPercentage ?? '—'}%)</dd></div>
                    <div><dt className="font-medium text-slate-600">Appeals</dt><dd>{refund.appealCount ?? refund.appeals?.length ?? 0}</dd></div>
                    <div><dt className="font-medium text-slate-600">Reviewed</dt><dd>{fmtDate(refund.reviewedAt)}</dd></div>
                    {refund.explanation && <div className="col-span-2 md:col-span-4"><dt className="font-medium text-slate-600">Explanation</dt><dd>{refund.explanation}</dd></div>}
                    {refund.rejectionReason && <div className="col-span-2 md:col-span-4"><dt className="font-medium text-slate-600">Rejection reason</dt><dd>{refund.rejectionReason}</dd></div>}
                    {refund.adminNotes && <div className="col-span-2 md:col-span-4"><dt className="font-medium text-slate-600">Admin notes</dt><dd>{refund.adminNotes}</dd></div>}
                  </dl>
                </td></tr>)}
              </React.Fragment>);
          })}
        </tbody>
      </table>
    </div>);
};
export default AdminRefundTable;

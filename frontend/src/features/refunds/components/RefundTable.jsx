import React from 'react';
import RefundStatusBadge from './RefundStatusBadge';
import { formatRefundReason } from '../utils/statusFormatter';

const fmtDate = (v) => (v ? new Date(v).toLocaleDateString() : '—');

/**
 * Rows are RefundRequestResource objects. Actions are status-gated to
 * what the backend allows: approve/reject while pending, retry when failed.
 */
const RefundTable = ({ refunds, onApprove, onReject, onRetry, onView, actingId }) => {
  if (!refunds.length) {
    return (
      <div className="rounded-lg border border-slate-200 p-8 text-center text-sm text-slate-500">
        No refund requests match these filters.
      </div>
    );
  }
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="min-w-full">
        <thead>
          <tr>
            {['Reference', 'User', 'Event', 'Ticket', 'Amount', 'Reason', 'Status', 'Submitted', 'Appeals', 'Actions'].map((h) => (
              <th key={h} className="border-b border-slate-200 p-3 text-left text-xs font-medium text-slate-600">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {refunds.map((refund) => {
            const busy = actingId === refund.refundRequestId;
            return (
              <tr key={refund.refundRequestId} className="border-b border-slate-100 hover:bg-slate-50">
                <td className="p-3 text-sm" title={refund.refundRequestId}>{refund.referenceNumber || refund.refundRequestId}</td>
                <td className="p-3 text-sm">{refund.user?.name ?? refund.userName ?? refund.guestEmail ?? refund.user?.email ?? '—'}</td>
                <td className="p-3 text-sm">{refund.ticket?.event?.title ?? (refund.eventId != null ? `#${refund.eventId}` : '—')}</td>
                <td className="p-3 text-sm">{refund.ticketId ?? '—'}</td>
                <td className="p-3 text-sm font-medium">{refund.formattedRefundAmount || `${refund.currency} ${refund.refundAmount}`}</td>
                <td className="p-3 text-sm">{formatRefundReason(refund.reason)}</td>
                <td className="p-3 text-sm"><RefundStatusBadge status={refund.status} label={refund.statusLabel} /></td>
                <td className="p-3 text-sm">{fmtDate(refund.createdAt)}</td>
                <td className="p-3 text-sm">{refund.appealCount ?? 0}</td>
                <td className="p-3 text-sm">
                  <div className="flex gap-2">
                    {onView && (
                      <button type="button" onClick={() => onView(refund)}
                        className="rounded bg-slate-100 px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-200">
                        View
                      </button>
                    )}
                    {refund.status === 'pending' && (
                      <>
                        <button type="button" disabled={busy} onClick={() => onApprove(refund)}
                          className="rounded bg-green-600 px-2 py-1 text-xs font-medium text-white hover:bg-green-700 disabled:opacity-50">
                          {busy ? 'Working…' : 'Approve'}
                        </button>
                        <button type="button" disabled={busy} onClick={() => onReject(refund)}
                          className="rounded bg-red-600 px-2 py-1 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50">
                          Reject
                        </button>
                      </>
                    )}
                    {refund.status === 'failed' && (
                      <button type="button" disabled={busy} onClick={() => onRetry(refund)}
                        className="rounded bg-indigo-600 px-2 py-1 text-xs font-medium text-white hover:bg-indigo-700 disabled:opacity-50">
                        {busy ? 'Working…' : 'Retry'}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default RefundTable;

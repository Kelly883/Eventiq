import React from 'react';
import { formatRefundDate } from '../utils/dateUtils';
import { formatRefundStatus } from '../utils/statusFormatter';
/** entries: [{label|status, date|timestamp|createdAt, actor|by, note}] */
const RefundHistoryList = ({ entries = [], history }) => {
  const items = (history ?? entries).filter(Boolean);
  if (!items.length) return <p className="text-sm text-slate-500">No status changes yet.</p>;
  return (
    <ul aria-label="Refund history" className="space-y-2">
      {items.map((e, i) => {
        const when = e.date ?? e.timestamp ?? e.createdAt ?? e.created_at;
        const actor = e.actor ?? e.by ?? e.reviewedBy;
        return (
          <li key={e.id ?? `${e.label ?? e.status}-${when ?? i}`} className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="font-medium text-slate-800">{e.label || formatRefundStatus(e.status)}</span>
            {when && <span className="text-slate-500">— {formatRefundDate(when)}</span>}
            {actor && <span className="text-slate-500">by {actor}</span>}
            {e.note && <span className="w-full text-slate-500">{e.note}</span>}
          </li>);
      })}
    </ul>);
};
export default RefundHistoryList;

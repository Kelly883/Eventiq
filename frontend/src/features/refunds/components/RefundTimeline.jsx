import React from 'react';
import { formatRefundDate } from '../utils/dateUtils';
import { formatRefundStatus } from '../utils/statusFormatter';
/** Stages submitted → under review → approved/rejected → processing → completed.
 *  Accepts a refund object or a history array of {status, timestamp}. */
const RefundTimeline = ({ refund, history }) => {
  const status = refund?.status ?? history?.[history.length - 1]?.status;
  if (!status && !refund) return null;
  const at = (keys) => keys.map((k) => refund?.[k]).find(Boolean)
    ?? history?.find((h) => keys.includes(h.status))?.timestamp ?? history?.find((h) => keys.includes(h.status))?.date;
  const rejected = status === 'rejected';
  const failed = status === 'failed';
  const stages = [
    { key: 'submitted', label: 'Submitted', date: at(['createdAt', 'created_at', 'pending']) },
    { key: 'review', label: 'Under review', date: at(['reviewedAt']) },
    { key: 'decision', label: rejected ? 'Rejected' : 'Approved', date: at(['approvedAt', 'rejected']) },
    { key: 'processing', label: 'Processing', date: at(['processingStartedAt', 'processing']) },
    { key: 'completed', label: failed ? 'Failed' : 'Completed', date: at(['completedAt', 'completed', 'failed']) },
  ];
  const currentIdx = rejected ? 2 : failed ? 4
    : { pending: 1, approved: 2, processing: 3, completed: 4 }[status] ?? 0;
  return (<ol aria-label="Refund progress" className="relative space-y-4 border-l border-slate-200 pl-5">
    {stages.map((s, i) => {
      const done = i < currentIdx || (i === currentIdx && status === 'completed');
      const current = i === currentIdx && status !== 'completed';
      const bad = (rejected && i === 2) || (failed && i === 4);
      return (<li key={s.key} className="relative" aria-current={current || bad ? 'step' : undefined}>
        <span aria-hidden className={`absolute -left-[27px] mt-1 h-3 w-3 rounded-full ${bad ? 'bg-red-600' : done || current ? 'bg-emerald-600' : 'bg-slate-300'}`} />
        <span className={done || current || bad ? 'font-medium text-slate-900' : 'text-slate-500'}>{s.label}</span>
        {s.date && <span className="block text-xs text-slate-500">{formatRefundDate(s.date)}</span>}
      </li>); })}
    {status && <li className="sr-only">Current status: {formatRefundStatus(status)}</li>}
  </ol>);
};
export default RefundTimeline;

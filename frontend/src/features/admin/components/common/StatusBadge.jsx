import React from 'react';
// PRD 183: active/published/completed green, pending/draft amber,
// suspended/cancelled/failed red, flagged orange, refunded blue.
const colors = {
  active: 'bg-green-100 text-green-800', published: 'bg-green-100 text-green-800',
  completed: 'bg-green-100 text-green-800', success: 'bg-green-100 text-green-800',
  approved: 'bg-green-100 text-green-800',
  pending: 'bg-amber-100 text-amber-800', pending_review: 'bg-amber-100 text-amber-800', draft: 'bg-amber-100 text-amber-800',
  suspended: 'bg-red-100 text-red-800', cancelled: 'bg-red-100 text-red-800',
  failed: 'bg-red-100 text-red-800', rejected: 'bg-red-100 text-red-800',
  flagged: 'bg-orange-100 text-orange-800',
  refunded: 'bg-blue-100 text-blue-800', partially_refunded: 'bg-blue-100 text-blue-800',
  processing: 'bg-blue-100 text-blue-800',
};
export const StatusBadge = ({ status, type, label }) => (
  <span data-status={status ?? 'unknown'} data-type={type}
    className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${colors[status] ?? 'bg-gray-100 text-gray-700'}`}>
    {label ?? (status === 'pending_review' ? 'pending review' : status ? String(status).replace(/_/g, ' ') : '—')}
  </span>
);
export default StatusBadge;

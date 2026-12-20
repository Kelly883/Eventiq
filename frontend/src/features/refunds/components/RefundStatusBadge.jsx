import React from 'react';
import { formatRefundStatus } from '../utils/statusFormatter';

// PRD 181 colour map: amber pending, green approved, red rejected,
// blue processing, gray completed/failed.
const CLASSES = {
  pending: 'bg-amber-100 text-amber-800',
  approved: 'bg-green-100 text-green-800',
  rejected: 'bg-red-100 text-red-800',
  processing: 'bg-blue-100 text-blue-800',
  completed: 'bg-gray-100 text-gray-700',
  failed: 'bg-gray-100 text-gray-700',
};
const RefundStatusBadge = ({ status, label }) => (
  <span data-status={status ?? 'unknown'} className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${CLASSES[status] ?? 'bg-slate-100 text-slate-700'}`}>
    {label || formatRefundStatus(status)}
  </span>
);
export default RefundStatusBadge;

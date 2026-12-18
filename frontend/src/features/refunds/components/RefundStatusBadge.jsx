import React from 'react';
import { formatRefundStatus } from '../utils/statusFormatter';

const CLASSES = {
  pending: 'bg-amber-100 text-amber-800',
  approved: 'bg-green-100 text-green-800',
  rejected: 'bg-red-100 text-red-800',
  processing: 'bg-indigo-100 text-indigo-800',
  completed: 'bg-emerald-100 text-emerald-800',
  failed: 'bg-rose-100 text-rose-800',
};

const RefundStatusBadge = ({ status, label }) => (
  <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${CLASSES[status] ?? 'bg-slate-100 text-slate-700'}`}>
    {label || formatRefundStatus(status)}
  </span>
);

export default RefundStatusBadge;

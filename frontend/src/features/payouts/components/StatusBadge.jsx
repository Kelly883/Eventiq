import React from 'react';
import { formatStatus } from '../utils';
// PRD 182: pending amber, calculated blue, approved green,
// processing purple, completed gray, failed red.
const COLORS = {
  pending: 'bg-amber-100 text-amber-800',
  calculated: 'bg-blue-100 text-blue-800',
  approved: 'bg-green-100 text-green-800',
  processing: 'bg-purple-100 text-purple-800',
  completed: 'bg-gray-100 text-gray-700',
  failed: 'bg-red-100 text-red-800',
  rejected: 'bg-red-100 text-red-800',
  cancelled: 'bg-gray-100 text-gray-700',
};
const StatusBadge = ({ status, size = 'medium' }) => (
  <span data-status={status ?? 'unknown'}
    className={`inline-flex items-center rounded-full font-semibold ${size === 'small' ? 'px-1.5 py-0 text-[10px] leading-4' : 'px-2 py-0.5 text-xs leading-5'} ${COLORS[status] ?? 'bg-gray-100 text-gray-700'}`}>
    {formatStatus(status)}
  </span>
);
export default StatusBadge;

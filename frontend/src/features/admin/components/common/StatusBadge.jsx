import React from 'react';

const colors = {
  active: 'bg-green-100 text-green-800',
  published: 'bg-green-100 text-green-800',
  success: 'bg-green-100 text-green-800',
  completed: 'bg-green-100 text-green-800',
  suspended: 'bg-red-100 text-red-800',
  cancelled: 'bg-red-100 text-red-800',
  failed: 'bg-red-100 text-red-800',
  flagged: 'bg-amber-100 text-amber-800',
  pending: 'bg-amber-100 text-amber-800',
  processing: 'bg-blue-100 text-blue-800',
  draft: 'bg-gray-100 text-gray-800',
  refunded: 'bg-purple-100 text-purple-800',
  partially_refunded: 'bg-purple-100 text-purple-800',
};

export const StatusBadge = ({ status }) => (
  <span className={`px-2 py-1 rounded text-xs font-medium ${colors[status] ?? 'bg-gray-100 text-gray-800'}`}>
    {status ?? '—'}
  </span>
);

import React from 'react';
import { formatStatus } from '../utils';

const StatusBadges = ({ status }) => {
  const statusColors = {
    pending: 'bg-yellow-100 text-yellow-800',
    calculated: 'bg-indigo-100 text-indigo-800',
    approved: 'bg-teal-100 text-teal-800',
    rejected: 'bg-red-100 text-red-800',
    processing: 'bg-blue-100 text-blue-800',
    completed: 'bg-green-100 text-green-800',
    failed: 'bg-red-100 text-red-800',
    cancelled: 'bg-gray-100 text-gray-800',
  };

  const colorClass = statusColors[status] || 'bg-gray-100 text-gray-800';

  return (
    <span className={`px-2 inline-flex text-xs leading-5 font-semibold rounded-full ${colorClass}`}>
      {formatStatus(status)}
    </span>
  );
};

export default StatusBadges;

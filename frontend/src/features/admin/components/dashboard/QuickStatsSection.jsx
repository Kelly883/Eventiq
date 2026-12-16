import React from 'react';

export const QuickStatsSection = ({ loading, data }) => {
  if (loading) return <div className="animate-pulse h-20 bg-gray-100 rounded" />;
  if (!data) return null;
  const stats = [
    ['Active events', data.activeEvents],
    ['Pending approvals', data.pendingApprovals],
    ['Flagged', data.flaggedTransactions],
    ['Failed payouts', data.failedPayouts],
  ];
  return (
    <div className="p-4 rounded bg-gray-50 border">
      <div className="text-sm text-gray-500">Quick Stats ({data.period})</div>
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-4">
        {stats.map(([label, value]) => (
          <div key={label}>
            <div className="text-xs text-gray-500">{label}</div>
            <div className="text-gray-900 font-semibold">{value}</div>
          </div>
        ))}
      </div>
    </div>
  );
};

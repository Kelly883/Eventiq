import React from 'react';
import { Link } from 'react-router-dom';
import { periodLabel } from '../../utils/metrics';

/**
 * Labels mirror the API definitions exactly:
 * - activeEvents: published events not yet ended (current, not period)
 * - pendingApprovals: draft events awaiting review + pending payouts
 * - flaggedTransactions: flagged events + blocking fraud events (current)
 * - failedPayouts: failed payouts within the period
 */
export const QuickStatsSection = ({ loading, data }) => {
  if (loading && !data) return <div className="animate-pulse h-20 bg-gray-100 rounded" aria-busy="true" />;
  if (!data) return null;
  const period = periodLabel(data.period);
  const stats = [
    { label: 'Active events (published, not ended)', value: data.activeEvents, to: '/admin/events?status=published' },
    { label: 'Pending approvals (draft events + pending payouts)', value: data.pendingApprovals, to: '/admin/approvals' },
    { label: 'Flagged events & blocking fraud', value: data.flaggedTransactions, to: '/admin/events?status=flagged' },
    { label: `Failed payouts (${period})`, value: data.failedPayouts, to: '/admin/settlements/dashboard' },
  ];
  return (
    <div className="p-4 rounded bg-gray-50 border">
      <div className="text-sm text-gray-500">Quick stats — {period}</div>
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-4">
        {stats.map(({ label, value, to }) => (
          <div key={label}>
            <div className="text-xs text-gray-500">{label}</div>
            <Link to={to} className="text-gray-900 font-semibold underline-offset-2 hover:underline">
              {value}
            </Link>
          </div>
        ))}
      </div>
    </div>
  );
};

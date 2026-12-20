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
export const QuickStatsSection = ({ loading, data, stats }) => {
  // Platform-health stats render only when the API actually supplies
  // them (uptime/apiResponseTime/dbQueryTime) — never fabricated.
  const health = stats ?? data?.health ?? null;
  const healthRows = health ? [
    health.uptime != null && { label: 'Uptime', value: `${health.uptime}%` },
    health.apiResponseTime != null && { label: 'API response time', value: `${health.apiResponseTime} ms` },
    health.dbQueryTime != null && { label: 'Database query time', value: `${health.dbQueryTime} ms` },
  ].filter(Boolean) : [];
  if (loading && !data) return <div className="animate-pulse h-20 bg-gray-100 rounded" aria-busy="true" />;
  if (!data && !healthRows.length) return null;
  const period = periodLabel(data?.period);
  const quickStats = data ? [
    { label: 'Active events (published, not ended)', value: data.activeEvents, to: '/admin/events?status=published' },
    { label: 'Pending approvals (draft events + pending payouts)', value: data.pendingApprovals, to: '/admin/approvals' },
    { label: 'Flagged events & blocking fraud', value: data.flaggedTransactions, to: '/admin/events?status=flagged' },
    { label: `Failed payouts (${period})`, value: data.failedPayouts, to: '/admin/settlements/dashboard' },
  ] : [];
  return (
    <div className="p-4 rounded bg-gray-50 border">
      <div className="text-sm text-gray-500">Quick stats — {period}</div>
      {healthRows.length > 0 && (
        <div className="mt-2 grid grid-cols-2 gap-4 sm:grid-cols-3" aria-label="Platform health">
          {healthRows.map(({ label, value }) => (
            <div key={label}><div className="text-xs text-gray-500">{label}</div>
              <div className="font-semibold text-gray-900">{value}</div></div>))}
        </div>)}
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-4">
        {quickStats.map(({ label, value, to }) => (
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

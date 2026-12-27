import React from 'react';
import { Link } from 'react-router-dom';
import { periodLabel } from '../../utils/metrics';

const ICONS = {
  events: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>
  ),
  approvals: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></svg>
  ),
  flagged: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" /><path d="M4 22v-7" /></svg>
  ),
  payouts: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="2" /><path d="M2 10h20" /></svg>
  ),
};

/**
 * Labels mirror the API definitions exactly:
 * - activeEvents: published events not yet ended (current, not period)
 * - pendingApprovals: draft events awaiting review + pending payouts
 * - flaggedTransactions: flagged events + blocking fraud events (current)
 * - failedPayouts: failed payouts within the period
 * A zero here is good news for approvals/flagged/failed — say so,
 * so an empty platform reads as "caught up", not broken.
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
  if (loading && !data) {
    return (
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-busy="true" aria-label="Loading quick stats">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} aria-hidden="true" className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-slate-100" />
        ))}
      </div>
    );
  }
  if (!data && !healthRows.length) return null;
  const period = periodLabel(data?.period);
  const quickStats = data ? [
    { icon: ICONS.events, chip: 'bg-indigo-100 text-indigo-600', label: 'Active events (published, not ended)', value: data.activeEvents, to: '/admin/events?status=published', zeroNote: 'No live events yet' },
    { icon: ICONS.approvals, chip: 'bg-emerald-100 text-emerald-600', label: 'Pending approvals (draft events + pending payouts)', value: data.pendingApprovals, to: '/admin/approvals', zeroNote: 'All caught up' },
    { icon: ICONS.flagged, chip: 'bg-rose-100 text-rose-600', label: 'Flagged events & blocking fraud', value: data.flaggedTransactions, to: '/admin/events?status=flagged', zeroNote: 'Nothing flagged' },
    { icon: ICONS.payouts, chip: 'bg-amber-100 text-amber-600', label: `Failed payouts (${period})`, value: data.failedPayouts, to: '/admin/settlements/dashboard', zeroNote: 'No failures' },
  ] : [];
  return (
    <section aria-label={`Quick stats — ${period}`}>
      <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Quick stats — {period}</h2>
      {healthRows.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="Platform health">
          {healthRows.map(({ label, value }) => (
            <div key={label} className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4">
              <div className="text-xs text-slate-500">{label}</div>
              <div className="mt-1 text-xl font-bold text-slate-900">{value}</div>
            </div>))}
        </div>)}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {quickStats.map(({ icon, chip, label, value, to, zeroNote }) => (
          <Link
            key={label}
            to={to}
            className="group min-h-[44px] min-w-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4 transition hover:-translate-y-0.5 hover:border-indigo-200 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          >
            <span aria-hidden="true" className={`flex h-10 w-10 items-center justify-center rounded-xl ${chip}`}>{icon}</span>
            <span className="mt-3 block break-words text-2xl font-extrabold tracking-tight text-slate-900 sm:text-3xl">{value ?? '—'}</span>
            <span className="mt-1 block text-xs leading-snug text-slate-500">{label}</span>
            {value === 0 && (
              <span className="mt-2 inline-block rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">{zeroNote}</span>
            )}
          </Link>
        ))}
      </div>
    </section>
  );
};

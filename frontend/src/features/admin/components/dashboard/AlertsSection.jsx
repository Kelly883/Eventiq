import React, { useState } from 'react';
import { Link } from 'react-router-dom';

const SEVERITY = {
  critical: { card: 'border-rose-200 bg-rose-50', chip: 'bg-rose-600 text-white', bar: 'bg-rose-500' },
  warning: { card: 'border-amber-200 bg-amber-50', chip: 'bg-amber-500 text-white', bar: 'bg-amber-500' },
  info: { card: 'border-sky-200 bg-sky-50', chip: 'bg-sky-600 text-white', bar: 'bg-sky-500' },
};

const relativeTime = (ts) => {
  if (!ts) return '';
  const then = new Date(ts).getTime();
  if (Number.isNaN(then)) return '';
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
};

export const AlertsSection = ({ loading, isLoading, data, alerts, severity, onSeverityChange, collapsible = true }) => {
  const [open, setOpen] = useState(true);
  const [internalSeverity, setInternalSeverity] = useState('');
  const activeSeverity = severity ?? internalSeverity;
  if ((loading ?? isLoading) && !(data ?? alerts ?? []).length) {
    return <div className="h-40 animate-pulse rounded-2xl border border-slate-200 bg-slate-100" aria-busy="true" aria-label="Loading alerts" />;
  }
  const all = data ?? alerts ?? [];
  const visible = activeSeverity ? all.filter((a) => a.severity === activeSeverity) : all;
  const setSeverity = (v) => { setInternalSeverity(v); onSeverityChange?.(v); };
  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4" aria-label="Alerts">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold text-slate-900">
          <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-lg bg-rose-100 text-rose-600">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
          </span>
          Alerts
          {all.length > 0 && (
            <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-700">{all.length}</span>
          )}
        </h2>
        <span className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <label className="sr-only" htmlFor="alert-severity-filter">Filter by severity</label>
          <select id="alert-severity-filter" value={activeSeverity} onChange={(e) => setSeverity(e.target.value)}
            className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-base focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:flex-none sm:text-sm">
            <option value="">All severities</option>
            <option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option>
          </select>
          {collapsible && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
            className="min-h-[44px] rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">{open ? 'Collapse' : 'Expand'}</button>}
        </span>
      </div>
      {open && (visible.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center">
          <span aria-hidden="true" className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10" /><path d="m9 12 2 2 4-4" /></svg>
          </span>
          <p className="mt-2 text-sm font-medium text-slate-700">{all.length ? 'No alerts at this severity.' : 'No alerts'}</p>
          {!all.length && <p className="mt-0.5 text-xs text-slate-500">All clear — nothing needs your attention right now.</p>}
        </div>
      ) : (
        <ul className="mt-3 space-y-2">
          {visible.map((alert) => {
            const sev = SEVERITY[alert.severity] ?? SEVERITY.info;
            return (
              <li key={alert.id} className={`relative overflow-hidden rounded-xl border p-3 pl-4 text-sm ${sev.card}`}>
                <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${sev.bar}`} />
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 break-words font-semibold text-slate-900">{alert.title}</span>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${sev.chip}`}>{alert.severity ?? 'info'}</span>
                </div>
                {alert.description && <div className="mt-0.5 break-words text-slate-700">{alert.description}</div>}
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
                  {alert.timestamp && (
                    <time dateTime={alert.timestamp} title={new Date(alert.timestamp).toLocaleString()}>{relativeTime(alert.timestamp)}</time>
                  )}
                  {alert.actionUrl && (
                    <Link className="inline-flex min-h-[44px] items-center font-semibold text-indigo-700 underline-offset-2 hover:underline sm:min-h-0" to={alert.actionUrl}>View</Link>
                  )}
                </div>
              </li>
            );
          })}
        </ul>))}
    </section>);
};
export default AlertsSection;

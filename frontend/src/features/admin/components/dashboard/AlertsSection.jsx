import React, { useState } from 'react';
import { Link } from 'react-router-dom';
const severityClass = {
  critical: 'bg-red-50 text-red-800 border-red-200',
  warning: 'bg-amber-50 text-amber-800 border-amber-200',
  info: 'bg-blue-50 text-blue-800 border-blue-200',
};
export const AlertsSection = ({ loading, isLoading, data, alerts, severity, onSeverityChange, collapsible = true }) => {
  const [open, setOpen] = useState(true);
  const [internalSeverity, setInternalSeverity] = useState('');
  const activeSeverity = severity ?? internalSeverity;
  if ((loading ?? isLoading) && !(data ?? alerts ?? []).length) return <div className="h-24 animate-pulse rounded bg-gray-100" aria-busy="true" />;
  const all = data ?? alerts ?? [];
  const visible = activeSeverity ? all.filter((a) => a.severity === activeSeverity) : all;
  const setSeverity = (v) => { setInternalSeverity(v); onSeverityChange?.(v); };
  return (
    <div className="p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-gray-900">Alerts</h2>
        <span className="flex items-center gap-2">
          <label className="sr-only" htmlFor="alert-severity-filter">Filter by severity</label>
          <select id="alert-severity-filter" value={activeSeverity} onChange={(e) => setSeverity(e.target.value)}
            className="min-h-[44px] rounded border px-2 py-1 text-sm sm:min-h-0">
            <option value="">All severities</option>
            <option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option>
          </select>
          {collapsible && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
            className="min-h-[44px] rounded border px-3 py-1 text-xs hover:bg-gray-100 sm:min-h-0">{open ? 'Collapse' : 'Expand'}</button>}
        </span>
      </div>
      {open && (visible.length === 0 ? (
        <div className="mt-2 text-sm text-gray-500">{all.length ? 'No alerts at this severity.' : 'No alerts'}</div>
      ) : (
        <ul className="mt-2 space-y-2">
          {visible.map((alert) => (
            <li key={alert.id} className={`rounded border p-3 text-sm ${severityClass[alert.severity] ?? severityClass.info}`}>
              <div className="font-medium">{alert.title} <span className="text-xs uppercase opacity-75">({alert.severity ?? 'info'})</span></div>
              <div>{alert.description}</div>
              <div className="mt-1 text-xs opacity-75">
                {alert.timestamp ? new Date(alert.timestamp).toLocaleString() : ''}
                {alert.actionUrl && <>{' · '}<Link className="underline" to={alert.actionUrl}>View</Link></>}
              </div>
            </li>))}
        </ul>))}
    </div>);
};
export default AlertsSection;

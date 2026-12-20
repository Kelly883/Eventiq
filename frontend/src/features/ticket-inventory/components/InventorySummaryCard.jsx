import React from 'react';

export function utilizationTone(pct) {
  if (pct == null) return 'bg-slate-300';
  if (pct >= 90) return 'bg-red-500';
  if (pct >= 70) return 'bg-amber-500';
  return 'bg-emerald-500';
}

/**
 * Two modes: single metric ({label, value, hint}) or the four-metric
 * overview ({totalCapacity, totalSold, totalAvailable,
 * utilizationPercentage}) with a color-coded utilization bar.
 */
const InventorySummaryCard = ({ label, value, hint, totalCapacity, totalSold, totalAvailable, utilizationPercentage }) => {
  if (label !== undefined) {
    return (
      <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</div>
        <div className="mt-1 text-2xl font-bold text-slate-900">{value ?? '—'}</div>
        {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
      </div>
    );
  }
  const pct = utilizationPercentage == null ? null : Math.max(0, Math.min(100, utilizationPercentage));
  const metrics = [
    ['Total capacity', totalCapacity],
    ['Tickets sold', totalSold],
    ['Tickets remaining', totalAvailable],
  ];
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {metrics.map(([name, v]) => (
        <InventorySummaryCard key={name} label={name} value={v} />
      ))}
      <div className="rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
        <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">Utilization</div>
        <div className="mt-1 text-2xl font-bold text-slate-900">{pct == null ? '—' : `${pct}%`}</div>
        <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-100" role="progressbar"
          aria-label="Utilization" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct ?? undefined}>
          <div data-testid="utilization-bar" className={`h-full ${utilizationTone(pct)}`} style={{ width: `${pct ?? 0}%` }} />
        </div>
      </div>
    </div>
  );
};

export default InventorySummaryCard;

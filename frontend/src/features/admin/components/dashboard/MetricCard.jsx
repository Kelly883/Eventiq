import React from 'react';

const trendArrow = { up: '▲', down: '▼', flat: '●' };
const ACCENTS = {
  indigo: 'bg-indigo-100 text-indigo-600',
  violet: 'bg-violet-100 text-violet-600',
  rose: 'bg-rose-100 text-rose-600',
  amber: 'bg-amber-100 text-amber-600',
  emerald: 'bg-emerald-100 text-emerald-600',
};

/**
 * Metric card. `trendLabel` must say what the trend actually compares
 * (e.g. "revenue vs previous 30 days") — a bare arrow next to a value
 * it does not describe is how these cards were mislabelled before.
 * Skeleton only before first data; polling refreshes keep the card.
 */
export const MetricCard = ({ loading, title, subtitle, value, trend, trendPercent, trendLabel, icon, accent = 'indigo', children }) => {
  if (loading && value === undefined && !children) {
    return <div className="h-28 animate-pulse rounded-2xl border border-slate-200 bg-slate-100" aria-busy="true" />;
  }
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition-shadow hover:shadow-md">
      <div className="flex items-start gap-3">
        {icon && (
          <span aria-hidden="true" className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${ACCENTS[accent] ?? ACCENTS.indigo}`}>
            {icon}
          </span>
        )}
        <div className="min-w-0">
          <div className="text-sm font-medium text-slate-500">{title}</div>
          {subtitle && <div className="text-xs text-slate-400">{subtitle}</div>}
        </div>
      </div>
      {children ?? (
        <div className="mt-3 text-3xl font-extrabold tracking-tight text-slate-900">{value ?? '—'}</div>
      )}
      {trend && (
        <div className={`mt-1 text-sm font-medium ${trend === 'up' ? 'text-emerald-600' : trend === 'down' ? 'text-rose-600' : 'text-slate-500'}`}
          role="img" aria-label={`trend ${trend}${trendPercent != null ? ` ${trendPercent}%` : ''}`}>
          <span aria-hidden="true">{trendArrow[trend] ?? ''}{trendPercent != null ? ` ${trendPercent}%` : ''}</span>{' '}
          <span className="font-normal text-slate-500">{trendLabel ?? `trend ${trend}`}</span>
        </div>
      )}
    </div>
  );
};

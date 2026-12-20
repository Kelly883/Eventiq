import React from 'react';

interface MetricCardProps {
  label: string;
  value: string | number;
  trend?: 'up' | 'down' | 'neutral';
  trendPercent?: number;
  loading?: boolean;
  className?: string;
}

/** Single delivery metric with optional trend; skeleton while loading. */
export const MetricCard: React.FC<MetricCardProps> = ({ label, value, trend, trendPercent, loading = false, className = '' }) => {
  if (loading) {
    return (
      <div role="status" aria-label={`Loading ${label}`} className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm ${className}`}>
        <div className="h-3 w-1/2 animate-pulse rounded bg-slate-200" />
        <div className="mt-2 h-7 w-1/3 animate-pulse rounded bg-slate-200" />
      </div>
    );
  }
  const valueStr = typeof value === 'number' ? value.toLocaleString() : String(value);
  return (
    <div className={`rounded-xl border border-slate-200 bg-white p-4 shadow-sm ${className}`}>
      <p className="truncate text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</p>
      <div className="mt-1 flex flex-wrap items-baseline gap-2">
        <span className="text-2xl font-extrabold text-slate-900">{valueStr}</span>
        {trend && (
          <span aria-label={`Trend ${trend}${trendPercent != null ? ` ${Math.abs(trendPercent)} percent` : ''}`}
            className={`rounded-md px-1.5 py-0.5 text-xs font-medium ${trend === 'up' ? 'bg-green-100 text-green-800' : trend === 'down' ? 'bg-red-100 text-red-800' : 'bg-slate-100 text-slate-600'}`}>
            {trend === 'up' ? '▲' : trend === 'down' ? '▼' : '—'}
            {trendPercent != null ? ` ${Math.abs(trendPercent)}%` : ''}
          </span>
        )}
      </div>
    </div>
  );
};
export default MetricCard;

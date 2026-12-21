import React from 'react';

export interface FraudMetricCardProps {
  title: string;
  value: number | string;
  trend?: 'up' | 'down' | 'neutral';
  trendPercent?: number;
  icon?: React.ReactNode;
  color?: string;
  loading?: boolean;
}

/** Summary metric card for the fraud dashboard header. */
export function FraudMetricCard({ title, value, trend, trendPercent, icon, color, loading = false }: FraudMetricCardProps) {
  if (loading) {
    return (
      <div role="status" aria-label={`Loading ${title}`} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="h-3 w-1/2 animate-pulse rounded bg-slate-200" />
        <div className="mt-2 h-7 w-1/3 animate-pulse rounded bg-slate-200" />
      </div>
    );
  }
  const trendLabel = trend && trend !== 'neutral'
    ? `${trend === 'up' ? '▲' : '▼'}${trendPercent != null ? ` ${Math.abs(trendPercent)}%` : ''}`
    : trend === 'neutral' ? '—' : null;
  return (
    <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-slate-500">
        {icon}
        {title}
      </p>
      <p className={`mt-1 break-words text-2xl font-bold ${color || 'text-slate-900'}`}>{value}</p>
      {trendLabel && (
        <p className={`mt-1 text-xs font-medium ${trend === 'up' ? 'text-red-600' : trend === 'down' ? 'text-green-600' : 'text-slate-500'}`}
          aria-label={`Trend ${trend}${trendPercent != null ? ` ${Math.abs(trendPercent)} percent` : ''}`}>
          {trendLabel}
        </p>
      )}
    </div>
  );
}
export default FraudMetricCard;

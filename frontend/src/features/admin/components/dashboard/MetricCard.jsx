import React from 'react';

const trendArrow = { up: '▲', down: '▼', flat: '●' };

/**
 * Metric card. `trendLabel` must say what the trend actually compares
 * (e.g. "revenue vs previous 30 days") — a bare arrow next to a value
 * it does not describe is how these cards were mislabelled before.
 * Skeleton only before first data; polling refreshes keep the card.
 */
export const MetricCard = ({ loading, title, subtitle, value, trend, trendPercent, trendLabel, icon, children }) => {
  if (loading && value === undefined && !children) {
    return <div className="animate-pulse h-24 bg-gray-100 rounded" aria-busy="true" />;
  }
  return (
    <div className="p-4 rounded bg-gray-50 border">
      <div className="flex items-center gap-2 text-sm text-gray-500">{icon && <span aria-hidden>{icon}</span>}{title}</div>
      {subtitle && <div className="text-xs text-gray-400">{subtitle}</div>}
      {children ?? (
        <div className="mt-2 text-2xl font-bold text-gray-900">{value ?? '—'}</div>
      )}
      {trend && (
        <div className={`mt-1 text-sm font-medium ${trend === 'up' ? 'text-green-600' : trend === 'down' ? 'text-red-600' : 'text-gray-500'}`}
          role="img" aria-label={`trend ${trend}${trendPercent != null ? ` ${trendPercent}%` : ''}`}>
          <span aria-hidden="true">{trendArrow[trend] ?? ''}{trendPercent != null ? ` ${trendPercent}%` : ''}</span>{' '}
          <span className="font-normal text-gray-500">{trendLabel ?? `trend ${trend}`}</span>
        </div>
      )}
    </div>
  );
};

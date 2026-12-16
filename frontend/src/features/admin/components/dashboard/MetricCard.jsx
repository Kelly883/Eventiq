import React from 'react';

const trendArrow = { up: '▲', down: '▼', flat: '●' };

export const MetricCard = ({ loading, title, value, trend }) => {
  if (loading) return <div className="animate-pulse h-24 bg-gray-100 rounded" />;
  return (
    <div className="p-4 rounded bg-gray-50 border">
      <div className="text-sm text-gray-500">{title}</div>
      <div className="mt-2 text-2xl font-bold text-gray-900">
        {value ?? '—'}
        {trend && (
          <span className="ml-2 text-sm text-gray-500" aria-label={`trend ${trend}`}>
            {trendArrow[trend] ?? ''} {trend}
          </span>
        )}
      </div>
    </div>
  );
};

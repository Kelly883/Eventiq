import React from 'react';
const TREND = {
  up: { arrow: '▲', cls: 'text-green-600', label: 'trending up' },
  down: { arrow: '▼', cls: 'text-red-600', label: 'trending down' },
  neutral: { arrow: '■', cls: 'text-gray-500', label: 'no change' },
  flat: { arrow: '■', cls: 'text-gray-500', label: 'no change' },
};
const AdminMetricCard = ({ name, title, value, trend, trendPercentage, suffix, icon, className }) => {
  const t = trend ? TREND[trend] ?? TREND.neutral : null;
  return (
    <div className={className || 'min-w-0 rounded-lg border border-slate-200 p-4'}>
      <div className="text-sm text-slate-500">{name ?? title}</div>
      <div className="mt-1 flex flex-wrap items-baseline gap-2">
        <span className="min-w-0 break-words text-2xl font-bold text-slate-900">{value}</span>
        {suffix && <span className="text-xs text-slate-500">{suffix}</span>}
        {t && <span className={`text-xs font-medium ${t.cls}`} role="img" aria-label={`${t.label}${trendPercentage != null ? ` ${trendPercentage}%` : ''}`}>
          <span aria-hidden>{t.arrow}</span>{trendPercentage != null ? ` ${trendPercentage}%` : ''}</span>}
      </div>
      {icon && <div className="text-xs text-slate-500">{icon}</div>}
    </div>);
};
export default AdminMetricCard;

import React from 'react';
import { formatCurrency } from '../utils';
const TREND = {
  up: { arrow: '▲', cls: 'text-green-600', label: 'trending up' },
  down: { arrow: '▼', cls: 'text-red-600', label: 'trending down' },
  neutral: { arrow: '■', cls: 'text-gray-500', label: 'no change' },
  flat: { arrow: '■', cls: 'text-gray-500', label: 'no change' },
};
/** PRD: cards=[{label,value,trend,trendPercentage}]. Legacy summary shapes still supported. */
const SummaryCards = ({ cards, summary, variant }) => {
  let list = cards;
  if (!list) {
    if (!summary) return null;
    const currency = summary.currency ?? 'NGN';
    const isAdmin = variant === 'admin' || summary.total_settled != null || summary.total_platform_fee != null;
    const raw = isAdmin
      ? [['Total Settled', summary.total_settled], ['Calculated', summary.total_calculated], ['Approved', summary.total_approved],
         ['Pending', summary.total_pending], ['Processing', summary.total_processing], ['Failed', summary.total_failed], ['Platform Fee', summary.total_platform_fee]]
      : [['Total Earned', summary.total_earned], ['Pending', summary.total_pending], ['Processed', summary.total_processed], ['Next Payout', summary.next_payout]];
    list = raw.map(([label, value]) => ({ label, value: formatCurrency(value, currency) }));
  }
  if (!list.length) return null;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {list.map((card) => {
        const t = card.trend ? TREND[card.trend] ?? TREND.neutral : null;
        return (
          <div key={card.label} className="rounded-lg border border-slate-200 bg-white p-5">
            <div className="text-sm font-medium text-gray-500">{card.label}</div>
            <div className="mt-1 flex items-baseline gap-2">
              <span className="text-2xl font-bold text-gray-900">{card.value}</span>
              {t && <span className={`text-xs font-medium ${t.cls}`} role="img"
                aria-label={`${t.label}${card.trendPercentage != null ? ` ${card.trendPercentage}%` : ''}`}>
                <span aria-hidden>{t.arrow}</span>{card.trendPercentage != null ? ` ${card.trendPercentage}%` : ''}</span>}
            </div>
          </div>);
      })}
    </div>);
};
export default SummaryCards;

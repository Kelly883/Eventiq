import React from 'react';
import { formatCurrency } from '../utils';
const TREND = {
  up: { arrow: '▲', cls: 'text-green-600', label: 'trending up' },
  down: { arrow: '▼', cls: 'text-red-600', label: 'trending down' },
  neutral: { arrow: '■', cls: 'text-gray-500', label: 'no change' },
  flat: { arrow: '■', cls: 'text-gray-500', label: 'no change' },
};
const SKELETON_LABELS = {
  organizer: ['Total Revenue', 'Pending Payout', 'Last Payout', 'Next Payout', 'Processed'],
  admin: ['Platform Fee (24h)', 'Pending Payouts', 'Settlement Success Rate', 'Avg Processing (hours)'],
};
/** PRD: cards=[{label,value,trend,trendPercentage}]. Legacy summary shapes still supported. */
const SummaryCards = ({ cards, summary, variant, loading = false }) => {
  let list = cards;
  if (!list) {
    if (!summary) {
      // While the summary request is in flight show labelled skeleton
      // cards in place — returning null left a blank gap above the
      // filters and the page jumped when the totals arrived. On
      // error (loading=false) render nothing; the page's error
      // banner with Retry explains the missing cards.
      if (!loading) return null;
      const labels = SKELETON_LABELS[variant === 'admin' ? 'admin' : 'organizer'];
      return (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
          role="status" aria-busy="true" aria-label="Loading payout summary">
          {labels.map((label) => (
            <div key={label} className="min-w-0 rounded-lg border border-slate-200 bg-white p-5">
              <div className="text-sm font-medium text-gray-500">{label}</div>
              <div className="mt-2 h-8 w-28 animate-pulse rounded bg-slate-100" aria-hidden />
            </div>))}
        </div>);
    }
    const currency = summary.currency ?? 'NGN';
    // Explicit variant only: mapSummary always fills total_settled /
    // total_platform_fee (0 when absent), so field presence cannot
    // distinguish organizer from admin — it made every organizer
    // see the admin platform-fee cards.
    const isAdmin = variant === 'admin';
    const fmtDate = (v) => (v ? new Date(v).toLocaleDateString() : '—');
    if (isAdmin) {
      list = [
        { label: 'Platform Fee (24h)', value: formatCurrency(summary.platform_fee_24h, currency) },
        { label: 'Pending Payouts', value: formatCurrency((summary.total_pending ?? 0) + (summary.total_calculated ?? 0) + (summary.total_approved ?? 0), currency) },
        { label: 'Settlement Success Rate', value: summary.settlement_success_rate != null ? `${summary.settlement_success_rate}%` : '—' },
        { label: 'Avg Processing (hours)', value: summary.avg_processing_hours != null ? summary.avg_processing_hours : '—' },
        ...[['Total Settled', summary.total_settled], ['Calculated', summary.total_calculated], ['Approved', summary.total_approved],
          ['Processing', summary.total_processing], ['Failed', summary.total_failed], ['Platform Fee', summary.total_platform_fee]]
          .map(([label, value]) => ({ label, value: formatCurrency(value, currency) })),
      ];
    } else {
      list = [
        { label: 'Total Revenue', value: formatCurrency(summary.total_earned, currency) },
        { label: 'Pending Payout', value: formatCurrency(summary.total_pending, currency) },
        { label: 'Last Payout', value: fmtDate(summary.last_payout_date) },
        { label: 'Next Payout', value: summary.next_payout ? `${formatCurrency(summary.next_payout, currency)}${summary.next_payout_date ? ` · ${fmtDate(summary.next_payout_date)}` : ''}` : '—' },
        { label: 'Processed', value: formatCurrency(summary.total_processed, currency) },
      ];
    }
    // Other currencies are shown as their own labelled cards —
    // totals are never summed across currencies. The primary
    // cards above describe only summary.currency.
    const others = Object.entries(summary.byCurrency ?? {})
      .filter(([code]) => code !== currency);
    if (others.length) {
      list = [
        ...list.map((card) => ({ ...card, label: `${card.label} (${currency})` })),
        ...others.flatMap(([code, entry]) => [
          { label: `Total Owed (${code})`, value: formatCurrency(entry.total_owed, code) },
          { label: `Pending Payout (${code})`, value: formatCurrency(entry.total_pending, code) },
          { label: `Processed (${code})`, value: formatCurrency(entry.total_processed ?? entry.total_settled, code) },
        ]),
      ];
    }
  }
  if (!list.length) return null;
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {list.map((card) => {
        const t = card.trend ? TREND[card.trend] ?? TREND.neutral : null;
        return (
          <div key={card.label} className="min-w-0 rounded-lg border border-slate-200 bg-white p-5">
            <div className="text-sm font-medium text-gray-500">{card.label}</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-2">
              <span className="min-w-0 break-words text-2xl font-bold text-gray-900">{card.value}</span>
              {t && <span className={`text-xs font-medium ${t.cls}`} role="img"
                aria-label={`${t.label}${card.trendPercentage != null ? ` ${card.trendPercentage}%` : ''}`}>
                <span aria-hidden>{t.arrow}</span>{card.trendPercentage != null ? ` ${card.trendPercentage}%` : ''}</span>}
            </div>
          </div>);
      })}
    </div>);
};
export default SummaryCards;

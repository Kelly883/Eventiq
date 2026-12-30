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
// Dashboard-family metric treatment (MetricCard): gradient icon
// tile, uppercase label, compact value, honest helper line. Helper
// copy describes the figure only — no invented state.
const CARD_META = [
  [/^Total Revenue/, 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', 'Ticket sales for your events'],
  [/^Pending Payout/, 'M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z', 'Calculated or awaiting payment'],
  [/^Last Payout/, 'M5 13l4 4L19 7', 'Most recent completed payout'],
  [/^Next Payout/, 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z', 'Upcoming scheduled payout'],
  [/^Processed/, 'M3 17l6-6 4 4 8-8m0 0h-6m6 0v6', 'Paid out so far'],
  [/^Total Owed/, 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', 'Owed to organizers'],
  [/^Platform Fee/, 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', 'Commission kept by the platform'],
  [/^Total Settled/, 'M5 13l4 4L19 7', 'Settlements completed'],
  [/^Settlement Success/, 'M9 12l2 2 4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z', 'Share of settlements paid'],
  [/^Avg Processing/, 'M12 8v4l3 3m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z', 'Average time to pay out'],
  [/^Failed/, 'M12 9v4m0 4h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z', 'Needs attention'],
];
const cardMeta = (label) => {
  const hit = CARD_META.find(([pattern]) => pattern.test(label));
  return hit
    ? { icon: hit[1], helper: hit[2] }
    : { icon: 'M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', helper: null };
};
// Two compact columns on phones: full-width p-5 cards stacked five
// deep read as giant empty blocks, especially at zero. The fifth
// organizer card spans both columns so the grid ends cleanly.
const gridClass = (count) =>
  `grid grid-cols-2 gap-3 sm:gap-4 ${count === 5 ? 'lg:grid-cols-5' : 'lg:grid-cols-4'}`;
const cardClass = (index, count) =>
  `min-w-0 rounded-3xl border border-slate-100 bg-white p-4 shadow-sm sm:p-5 ${count === 5 && index === 4 ? 'col-span-2 lg:col-span-1' : ''}`;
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
        <div className={gridClass(labels.length)}
          role="status" aria-busy="true" aria-label="Loading payout summary">
          {labels.map((label, index) => (
            <div key={label} className={cardClass(index, labels.length)}>
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500">{label}</div>
              <div className="mt-2 h-7 w-24 max-w-full animate-pulse rounded bg-slate-100" aria-hidden />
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
    <div className={gridClass(list.length)} aria-label="Payout summary">
      {list.map((card, index) => {
        const t = card.trend ? TREND[card.trend] ?? TREND.neutral : null;
        const { icon, helper } = cardMeta(card.label);
        const empty = card.value === '—' || card.value == null || card.value === '';
        return (
          <div key={card.label} className={cardClass(index, list.length)} role="group" aria-label={card.label}>
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm" aria-hidden="true">
                <svg className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d={icon} />
                </svg>
              </span>
              <p className="min-w-0 text-xs font-semibold uppercase tracking-wider text-slate-500">{card.label}</p>
            </div>
            <div className="mt-3 flex flex-wrap items-baseline gap-2">
              <span className={`min-w-0 break-words font-bold ${empty ? 'text-lg text-slate-500' : 'text-xl text-slate-800 sm:text-2xl'}`}>
                {empty ? 'None yet' : card.value}
              </span>
              {t && <span className={`text-xs font-medium ${t.cls}`} role="img"
                aria-label={`${t.label}${card.trendPercentage != null ? ` ${card.trendPercentage}%` : ''}`}>
                <span aria-hidden>{t.arrow}</span>{card.trendPercentage != null ? ` ${card.trendPercentage}%` : ''}</span>}
            </div>
            {helper && <p className="mt-1 text-xs font-medium text-slate-400">{helper}</p>}
          </div>);
      })}
    </div>);
};
export default SummaryCards;

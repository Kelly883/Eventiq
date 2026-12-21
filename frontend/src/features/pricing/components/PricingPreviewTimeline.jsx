import React, { useEffect, useState } from 'react';
import { effectiveTierPrice, formatDateRange, formatPrice, windowStatus } from '../utils';

const phaseOf = (win, now) => {
  const key = windowStatus(win, now).key;
  if (key === 'live' || key === 'sold_out') return 'active';
  if (key === 'scheduled') return 'upcoming';
  return 'past';
};
const PHASE_STYLES = {
  active: 'border-emerald-300 bg-emerald-50 text-emerald-800',
  upcoming: 'border-blue-300 bg-blue-50 text-blue-800',
  past: 'border-slate-200 bg-slate-50 text-slate-500',
};
const countdown = (target, now) => {
  const diff = target - now;
  if (diff <= 0) return 'now';
  const days = Math.floor(diff / 86400000);
  const hours = Math.floor((diff % 86400000) / 3600000);
  const minutes = Math.floor((diff % 3600000) / 60000);
  const seconds = Math.floor((diff % 60000) / 1000);
  return days > 0 ? `${days}d ${hours}h` : hours > 0 ? `${hours}h ${minutes}m` : `${minutes}m ${seconds}s`;
};

/**
 * Vertical price schedule for one category in the preview: current price
 * prominent, windows colour-coded active/upcoming/past, live countdown to
 * the next price change.
 */
const PricingPreviewTimeline = ({ tier, category, windows = [], loading = false, error = null }) => {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const cat = tier || category;
  if (loading) return <div role="status" aria-label="Loading pricing preview timeline">Loading…</div>;
  if (error) return <div role="alert">{typeof error === 'string' ? error : 'Could not load pricing preview.'}</div>;
  if (!cat) return null;
  const own = windows
    .filter((w) => String(w.ticket_category_id) === String(cat.id) && !w.deleted_at)
    .sort((a, b) => new Date(a.start_date_time) - new Date(b.start_date_time));
  const current = effectiveTierPrice(cat, windows, now);
  const nextChange = own
    .flatMap((w) => [new Date(w.start_date_time).getTime(), new Date(w.end_date_time).getTime()])
    .filter((t) => t > now.getTime())
    .sort((a, b) => a - b)[0];
  return (
    <section className="pricing-preview-timeline" aria-label={`Pricing schedule for ${cat.name || 'category'}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h4 className="min-w-0 text-sm font-semibold text-[#333333] break-words">{cat.name || `Tier #${cat.id}`}</h4>
        <p className="text-base font-bold text-[#333333]">
          Current price: {formatPrice(current.price, cat.currency || 'NGN')}
        </p>
      </div>
      {nextChange && (
        <p className="text-xs text-[#999999]" role="status">
          Next price change in {countdown(nextChange, now)}
        </p>
      )}
      {own.length === 0 ? (
        <p className="text-xs text-[#999999]">No pricing windows — buyers see the base or early-bird price.</p>
      ) : (
        <ol className="mt-2 space-y-2">
          {own.map((win) => {
            const phase = phaseOf(win, now);
            return (
              <li key={win.id} className={`rounded-lg border px-3 py-2 ${PHASE_STYLES[phase]}`}>
                <span className="text-sm font-medium">{win.window_name || `Window #${win.id}`}</span>
                {' '}• {formatPrice(win.price, cat.currency || 'NGN')}
                <span className="ml-2 text-xs capitalize">{{ active: 'Live now', upcoming: 'Upcoming', past: 'Past' }[phase]}</span>
                <span className="block text-xs opacity-80">
                  {formatDateRange(win.start_date_time, win.end_date_time)}
                  {win.quantity_limit != null ? ` • Sold: ${win.quantity_sold ?? 0} / ${win.quantity_limit}` : ` • Sold: ${win.quantity_sold ?? 0}`}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
};
export default PricingPreviewTimeline;

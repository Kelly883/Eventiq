import React from 'react';

const BAR_COLORS = ['bg-indigo-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500', 'bg-sky-500', 'bg-purple-500'];

/**
 * Accessible horizontal bar chart for breakdown data (PRD 209/210):
 * replaces text-only "Method 40% (3) · ..." summaries. Values are
 * real counts from the caller; percentages derive from their total.
 * Rendered as a list so screen readers get label + count + share.
 */
export const BreakdownChart = ({ title, entries, formatLabel = (v) => v }) => {
  const clean = (entries ?? []).filter(([, count]) => Number(count) > 0);
  const total = clean.reduce((sum, [, count]) => sum + Number(count), 0);
  if (!clean.length || total === 0) return null;
  const max = Math.max(...clean.map(([, count]) => Number(count)));

  return (
    <figure aria-label={title} className="min-w-[220px] flex-1">
      <figcaption className="mb-1 text-xs font-semibold text-slate-600">{title}</figcaption>
      <ul className="space-y-1">
        {clean.map(([label, count], i) => {
          const pct = Math.round((Number(count) / total) * 100);
          return (
            <li key={label} className="flex items-center gap-2 text-xs text-slate-600">
              <span className="w-28 shrink-0 truncate">{formatLabel(label)}</span>
              <span className="h-3 flex-1 overflow-hidden rounded bg-slate-100" aria-hidden="true">
                <span
                  className={`block h-full rounded ${BAR_COLORS[i % BAR_COLORS.length]}`}
                  style={{ width: `${Math.max(4, (Number(count) / max) * 100)}%` }}
                />
              </span>
              <span className="w-16 shrink-0 text-right tabular-nums">{pct}% ({count})</span>
            </li>
          );
        })}
      </ul>
    </figure>
  );
};

export default BreakdownChart;

import React from 'react';

const fmtDate = (v) => {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString();
};

/** Pricing-window sub-row under a tier in the detailed inventory table. */
const PricingWindowRow = ({ window: w, onAdjust, isExpanded = true }) => {
  if (!isExpanded) return null;
  const start = fmtDate(w.startDateTime ?? w.startDate);
  const end = fmtDate(w.endDateTime ?? w.endDate);
  return (
    <tr className="bg-slate-50 text-sm text-slate-600">
      <td className="px-4 py-2 pl-10">
        <span className="break-words">{w.windowName ?? 'Pricing window'}</span>
        {w.isActive
          ? <span className="ml-2 text-xs font-semibold text-emerald-700">Active</span>
          : <span className="ml-2 text-xs font-semibold text-slate-400">Inactive</span>}
        {(start || end) && <span className="block text-xs text-slate-400">{start ?? '—'} – {end ?? '—'}</span>}
      </td>
      <td className="px-4 py-2">—</td>
      <td className="px-4 py-2">{w.quantityLimit ?? '—'}</td>
      <td className="px-4 py-2">{w.quantitySold ?? 0}</td>
      <td className="px-4 py-2">{w.quantityAvailable ?? '—'}</td>
      <td className="px-4 py-2">—</td>
      <td className="px-4 py-2 text-right">
        {onAdjust && (
          <button type="button" onClick={() => onAdjust(String(w.windowId))}
            aria-label={`Adjust ${w.windowName ?? 'pricing window'}`}
            className="text-sm font-semibold text-indigo-600 hover:text-indigo-800">Adjust</button>
        )}
      </td>
    </tr>
  );
};

export default PricingWindowRow;

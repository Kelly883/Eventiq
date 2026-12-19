import React from 'react';

/** Pricing-window sub-row under a tier in the detailed inventory table. */
const PricingWindowRow = ({ window: w, onAdjust }) => (
  <tr className="bg-slate-50 text-sm text-slate-600">
    <td className="px-4 py-2 pl-10">
      {w.windowName ?? 'Pricing window'}
      {w.isActive ? <span className="ml-2 text-xs font-semibold text-emerald-700">Active</span> : null}
    </td>
    <td className="px-4 py-2">{w.quantityLimit ?? '—'}</td>
    <td className="px-4 py-2">{w.quantitySold ?? 0}</td>
    <td className="px-4 py-2">{w.quantityAvailable ?? '—'}</td>
    <td className="px-4 py-2">—</td>
    <td className="px-4 py-2 text-right">
      <button type="button" onClick={() => onAdjust?.(String(w.windowId))} className="text-sm font-semibold text-indigo-600 hover:text-indigo-800">
        Adjust
      </button>
    </td>
  </tr>
);

export default PricingWindowRow;

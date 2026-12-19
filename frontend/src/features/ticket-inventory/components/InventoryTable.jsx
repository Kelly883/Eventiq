import React from 'react';
import PricingWindowRow from './PricingWindowRow';

/**
 * Detailed inventory table (GET .../inventory -> { tiers: [...] }).
 * onAdjust(tierIdOrWindowId) opens the adjust modal preselected.
 */
const InventoryTable = ({ tiers = [], onAdjust }) => {
  if (!tiers.length) {
    return (
      <div className="bg-white p-6 rounded-xl border border-slate-100 shadow-sm text-sm text-slate-600">
        No ticket tiers with inventory yet. Create a ticket tier and its stock will appear here.
      </div>
    );
  }
  return (
    <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-x-auto">
      <table className="w-full text-left">
        <thead>
          <tr className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
            <th className="px-4 py-3">Ticket tier</th>
            <th className="px-4 py-3">Allocated</th>
            <th className="px-4 py-3">Sold</th>
            <th className="px-4 py-3">Available</th>
            <th className="px-4 py-3">Utilization</th>
            <th className="px-4 py-3 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {tiers.map((tier) => (
            <React.Fragment key={tier.tierId}>
              <tr className="border-b border-slate-50 text-sm text-slate-800">
                <td className="px-4 py-3 font-semibold">
                  {tier.tierName ?? `Tier ${tier.tierId}`}
                  {tier.isLowStock && (
                    <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">Low stock</span>
                  )}
                </td>
                <td className="px-4 py-3">{tier.totalAllocated ?? tier.allocated ?? '—'}</td>
                <td className="px-4 py-3">{tier.totalSold ?? tier.sold ?? 0}</td>
                <td className="px-4 py-3">{tier.totalAvailable ?? tier.available ?? '—'}</td>
                <td className="px-4 py-3">
                  {tier.utilizationPercentage != null ? `${tier.utilizationPercentage}%` : '—'}
                </td>
                <td className="px-4 py-3 text-right">
                  <button type="button" onClick={() => onAdjust?.(String(tier.tierId))} className="text-sm font-semibold text-indigo-600 hover:text-indigo-800">
                    Adjust
                  </button>
                </td>
              </tr>
              {(tier.pricingWindows ?? []).map((w) => (
                <PricingWindowRow key={w.windowId} window={w} onAdjust={onAdjust} />
              ))}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
};

export default InventoryTable;

import React, { useMemo, useState } from 'react';
import PricingWindowRow from './PricingWindowRow';

const COLUMNS = [
  { key: 'tierName', label: 'Ticket tier', value: (t) => t.tierName ?? '' },
  { key: 'basePrice', label: 'Base price', value: (t) => t.basePrice ?? -1 },
  { key: 'allocated', label: 'Allocated', value: (t) => t.totalAllocated ?? t.allocated ?? -1 },
  { key: 'sold', label: 'Sold', value: (t) => t.totalSold ?? t.sold ?? 0 },
  { key: 'available', label: 'Available', value: (t) => t.totalAvailable ?? t.available ?? -1 },
  { key: 'utilization', label: 'Utilization', value: (t) => t.utilizationPercentage ?? -1 },
];

/**
 * Detailed inventory table (GET .../inventory -> { tiers: [...] }).
 * Sortable headers, expandable pricing-window rows, loading/error states.
 * onAdjust(tierIdOrWindowId) opens the adjust modal preselected.
 */
const InventoryTable = ({ tiers = [], onAdjust, loading = false, error = null, onRetry,
  sortBy: sortByProp, sortOrder: sortOrderProp, onSort, onExpandRow }) => {
  const [sortBy, setSortBy] = useState(sortByProp ?? null);
  const [sortOrder, setSortOrder] = useState(sortOrderProp ?? 'asc');
  const [expanded, setExpanded] = useState(() => new Set(tiers.map((t) => t.tierId)));
  const [tierFilter, setTierFilter] = useState('');
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const visibleTiers = useMemo(() => tiers.filter((t) =>
    (!tierFilter || (t.tierName ?? '').toLowerCase().includes(tierFilter.toLowerCase()))
    && (!lowStockOnly || t.isLowStock)), [tiers, tierFilter, lowStockOnly]);

  const sorted = useMemo(() => {
    if (!sortBy) return visibleTiers;
    const col = COLUMNS.find((c) => c.key === sortBy);
    if (!col) return visibleTiers;
    const dir = sortOrder === 'desc' ? -1 : 1;
    return [...visibleTiers].sort((a, b) => {
      const va = col.value(a); const vb = col.value(b);
      return (typeof va === 'string' ? va.localeCompare(vb) : va - vb) * dir;
    });
  }, [visibleTiers, sortBy, sortOrder]);

  const toggleSort = (key) => {
    const nextOrder = sortBy === key && sortOrder === 'asc' ? 'desc' : 'asc';
    setSortBy(key); setSortOrder(nextOrder);
    onSort?.(key, nextOrder);
  };
  const toggleExpand = (tierId) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(tierId)) next.delete(tierId); else next.add(tierId);
      onExpandRow?.(tierId, next.has(tierId));
      return next;
    });
  };

  if (loading) {
    return (
      <div role="status" aria-label="Loading inventory" aria-busy="true"
        className="space-y-3 rounded-xl border border-slate-100 bg-white p-5 shadow-sm">
        {[0, 1, 2].map((i) => <div key={i} data-testid="inventory-skeleton" className="h-10 animate-pulse rounded-lg bg-slate-100 motion-reduce:animate-none" />)}
      </div>
    );
  }
  if (error) {
    return (
      <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-700">
        {error}{' '}
        {onRetry && <button type="button" onClick={onRetry} className="font-semibold underline">Retry</button>}
      </div>
    );
  }
  if (!tiers.length) {
    return (
      <div className="rounded-xl border border-slate-100 bg-white p-6 text-sm text-slate-600 shadow-sm">
        No ticket tiers with inventory yet. Create a ticket tier and its stock will appear here.
      </div>
    );
  }
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <input type="search" aria-label="Filter tiers by name"
          placeholder="Filter tiers…"
          value={tierFilter} onChange={(e) => setTierFilter(e.target.value)}
          className="max-w-full rounded-lg border border-slate-200 px-3 py-2 text-sm" />
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input type="checkbox" checked={lowStockOnly}
            onChange={(e) => setLowStockOnly(e.target.checked)} />
          Low stock only
        </label>
      </div>
      {visibleTiers.length === 0 ? (
        <div className="rounded-xl border border-slate-100 bg-white p-6 text-sm text-slate-600 shadow-sm">
          No tiers match this filter.
        </div>
      ) : (
    <div className="max-w-full overflow-x-auto rounded-xl border border-slate-100 bg-white shadow-sm">
      <table className="w-full text-left">
        <caption className="sr-only">Ticket inventory by tier</caption>
        <thead>
          <tr className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
            {COLUMNS.map((col) => (
              <th key={col.key} scope="col" className="px-4 py-3"
                aria-sort={sortBy === col.key ? (sortOrder === 'asc' ? 'ascending' : 'descending') : undefined}>
                <button type="button" onClick={() => toggleSort(col.key)}
                  aria-label={`Sort by ${col.label}`}
                  className="font-semibold uppercase tracking-wide hover:text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500">
                  {col.label}{sortBy === col.key ? (sortOrder === 'asc' ? ' ↑' : ' ↓') : ''}
                </button>
              </th>
            ))}
            <th scope="col" className="px-4 py-3 text-right">Actions</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((tier) => {
            const windows = tier.pricingWindows ?? [];
            const isExpanded = expanded.has(tier.tierId);
            return (
              <React.Fragment key={tier.tierId}>
                <tr className="border-b border-slate-50 text-sm text-slate-800">
                  <td className="px-4 py-3 font-semibold">
                    {windows.length > 0 && (
                      <button type="button" onClick={() => toggleExpand(tier.tierId)}
                        aria-expanded={isExpanded}
                        aria-label={`${isExpanded ? 'Collapse' : 'Expand'} pricing windows for ${tier.tierName ?? 'tier'}`}
                        className="mr-2 text-slate-500 hover:text-slate-800">{isExpanded ? '▾' : '▸'}</button>
                    )}
                    <span className="break-words">{tier.tierName ?? `Tier ${tier.tierId}`}</span>
                    {tier.isLowStock && (
                      <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-800">Low stock</span>
                    )}
                  </td>
                  <td className="px-4 py-3">{tier.basePrice != null ? Number(tier.basePrice).toFixed(2) : '—'}</td>
                  <td className="px-4 py-3">{tier.totalAllocated ?? tier.allocated ?? '—'}</td>
                  <td className="px-4 py-3">{tier.totalSold ?? tier.sold ?? 0}</td>
                  <td className="px-4 py-3">{tier.totalAvailable ?? tier.available ?? '—'}</td>
                  <td className="px-4 py-3">
                    {tier.utilizationPercentage != null ? (
                      <span className="flex items-center gap-2">
                        <span className="h-2 w-20 overflow-hidden rounded bg-slate-100"
                          role="progressbar"
                          aria-label={`${tier.tierName ?? 'Tier'} utilization`}
                          aria-valuemin={0} aria-valuemax={100}
                          aria-valuenow={Math.min(100, Math.max(0, tier.utilizationPercentage))}>
                          <span className={`block h-full ${
                            tier.utilizationPercentage >= 90 ? 'bg-red-500'
                              : tier.utilizationPercentage >= 70 ? 'bg-amber-500' : 'bg-emerald-500'}`}
                            style={{ width: `${Math.min(100, tier.utilizationPercentage)}%` }} />
                        </span>
                        {tier.utilizationPercentage}%
                      </span>
                    ) : '—'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {onAdjust && (
                      <button type="button" onClick={() => onAdjust(String(tier.tierId))}
                        aria-label={`Adjust ${tier.tierName ?? 'tier'}`}
                        className="text-sm font-semibold text-indigo-600 hover:text-indigo-800">Adjust</button>
                    )}
                  </td>
                </tr>
                {windows.map((w) => (
                  <PricingWindowRow key={w.windowId} window={w} onAdjust={onAdjust} isExpanded={isExpanded} />
                ))}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
      )}
    </div>
  );
};

export default InventoryTable;

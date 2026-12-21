import React, { useCallback, useEffect, useRef, useState } from 'react';
import { showToast } from '../../../lib/api';
import { inventoryService, inventoryErrorMessage } from '../services/inventoryService';

const TYPES = ['', 'manual_increase', 'manual_decrease', 'reallocation', 'system_correction'];
const LIMIT = 20;

/**
 * Paginated audit trail (GET .../inventory/audit-log, newest first from
 * the server). Filters: tier (from `tiers`), adjustment type; organizer
 * filter is supported via the `filters` prop (needs a user id).
 */
const InventoryAuditLog = ({ eventId, tiers = [], filters: filtersProp, onFilterChange,
  page: pageProp, onPageChange, refreshKey = 0 }) => {
  const [adjustments, setAdjustments] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(pageProp ?? 1);
  const [filters, setFilters] = useState(filtersProp ?? { tierFilter: '', adjustmentType: '' });

  const adjustmentsRef = useRef([]);
  const lastGoodRef = useRef({ filters: filtersProp ?? { tierFilter: '', adjustmentType: '' }, page: 1 });
  const load = useCallback(async () => {
    void refreshKey; // reload trigger from parent after an adjustment
    setLoading(true);
    try {
      const params = { page, limit: LIMIT };
      if (filters.tierFilter) params.tierFilter = filters.tierFilter;
      if (filters.adjustmentType) params.adjustmentType = filters.adjustmentType;
      if (filters.organizerFilter) params.organizerFilter = filters.organizerFilter;
      const data = await inventoryService.getAuditLogs(eventId, params);
      setAdjustments(data.adjustments ?? []);
      adjustmentsRef.current = data.adjustments ?? [];
      setTotal(data.total ?? 0);
      setError(null);
      lastGoodRef.current = { filters, page };
    } catch (err) {
      // PRD 300: pagination/filter failure keeps loaded entries and
      // reverts to the last filter/page that loaded.
      const message = inventoryErrorMessage(err, 'Could not load the audit log. Please try again.');
      setError(message);
      if (adjustmentsRef.current.length > 0) {
        showToast('Could not load audit entries', message, 'error');
        if (JSON.stringify(filters) !== JSON.stringify(lastGoodRef.current.filters)) {
          setFilters(lastGoodRef.current.filters);
        }
        if (page !== lastGoodRef.current.page) setPage(lastGoodRef.current.page);
      }
    } finally { setLoading(false); }
  }, [eventId, page, filters, refreshKey]);

  useEffect(() => { load(); }, [load]);

  const updateFilter = (key, value) => {
    const next = { ...filters, [key]: value };
    setFilters(next); setPage(1);
    onFilterChange?.(next); onPageChange?.(1);
  };
  const goPage = (next) => { setPage(next); onPageChange?.(next); };
  const totalPages = Math.max(1, Math.ceil(total / LIMIT));

  return (
    <section aria-label="Inventory audit log" className="rounded-xl border border-slate-100 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
        <h3 className="font-bold text-slate-800">Adjustment history</h3>
        <div className="flex flex-wrap gap-2">
          <label className="sr-only" htmlFor="audit-tier-filter">Filter by tier</label>
          <select id="audit-tier-filter" value={filters.tierFilter ?? ''}
            onChange={(e) => updateFilter('tierFilter', e.target.value)}
            className="rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
            <option value="">All tiers</option>
            {tiers.map((t) => <option key={t.tierId} value={t.tierId}>{t.tierName ?? `Tier ${t.tierId}`}</option>)}
          </select>
          <label className="sr-only" htmlFor="audit-type-filter">Filter by adjustment type</label>
          <select id="audit-type-filter" value={filters.adjustmentType ?? ''}
            onChange={(e) => updateFilter('adjustmentType', e.target.value)}
            className="rounded-lg border border-slate-200 px-2 py-1.5 text-sm">
            {TYPES.map((t) => <option key={t} value={t}>{t ? t.replace(/_/g, ' ') : 'All types'}</option>)}
          </select>
        </div>
      </div>
      {error && adjustments.length > 0 && (
        <div role="alert" className="p-4 pb-0 text-sm text-red-700">
          {error} <button type="button" onClick={load} className="font-semibold underline">Retry</button>
        </div>
      )}
      {loading && adjustments.length === 0 ? (
        <div role="status" aria-busy="true" className="space-y-3 p-4">
          {[0, 1, 2].map((i) => <div key={i} data-testid="audit-skeleton" className="h-8 animate-pulse rounded bg-slate-100 motion-reduce:animate-none" />)}
        </div>
      ) : error && adjustments.length === 0 ? (
        <div role="alert" className="p-4 text-sm text-red-700">
          {error} <button type="button" onClick={load} className="font-semibold underline">Retry</button>
        </div>
      ) : adjustments.length === 0 ? (
        <p className="p-4 text-sm text-slate-500">No inventory adjustments recorded yet.</p>
      ) : (
        <div className="max-w-full overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="sr-only">Inventory adjustments, most recent first</caption>
            <thead><tr className="border-b border-slate-100 text-xs uppercase tracking-wide text-slate-500">
              <th scope="col" className="px-4 py-3">Date/time</th>
              <th scope="col" className="px-4 py-3">Organizer</th>
              <th scope="col" className="px-4 py-3">Tier</th>
              <th scope="col" className="px-4 py-3">Type</th>
              <th scope="col" className="px-4 py-3">Before → After</th>
              <th scope="col" className="px-4 py-3">Delta</th>
              <th scope="col" className="px-4 py-3">Reason</th>
            </tr></thead>
            <tbody>
              {adjustments.map((adj) => (
                <tr key={adj.id} className="border-b border-slate-50">
                  <td className="whitespace-nowrap px-4 py-2">{adj.createdAt ? new Date(adj.createdAt).toLocaleString() : '—'}</td>
                  <td className="px-4 py-2">{adj.organizerName ?? '—'}</td>
                  <td className="px-4 py-2">{adj.tierName ?? '—'}</td>
                  <td className="px-4 py-2">{String(adj.adjustmentType ?? '').replace(/_/g, ' ')}</td>
                  <td className="px-4 py-2">{adj.quantityBefore} → {adj.quantityAfter}</td>
                  <td className={`px-4 py-2 font-semibold ${adj.quantityDelta > 0 ? 'text-emerald-700' : adj.quantityDelta < 0 ? 'text-red-700' : 'text-slate-500'}`}>
                    {adj.quantityDelta > 0 ? `+${adj.quantityDelta}` : adj.quantityDelta}
                  </td>
                  <td className="px-4 py-2">{adj.reason || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {totalPages > 1 && (
        <nav aria-label="Audit log pagination" className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
          <button type="button" disabled={page <= 1} onClick={() => goPage(page - 1)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold disabled:opacity-40">Previous</button>
          <span aria-live="polite">Page {page} of {totalPages}</span>
          <button type="button" disabled={page >= totalPages} onClick={() => goPage(page + 1)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 font-semibold disabled:opacity-40">Next</button>
        </nav>
      )}
    </section>
  );
};

export default InventoryAuditLog;

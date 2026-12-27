import React, { useState } from 'react';
import { AUDIT_LOG_ACTIONS, AUDIT_LOG_TARGET_TYPES, AUDIT_LOG_STATUSES, COMPLIANCE_CLASSIFICATIONS } from '../types/audit';
const label = (v) => v.replace(/[._]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const toArray = (v) => (Array.isArray(v) ? v : v ? String(v).split(',').filter(Boolean) : []);
export const EMPTY_AUDIT_FILTERS = { query: '', start: '', end: '', action: '', actions: '', targetType: '', targetTypes: '', status: '', statuses: '', classification: '', classifications: '' };
/**
 * Collapsible filter panel: date range, action/targetType/status/
 * classification multi-selects (comma-joined for URL state), search
 * (target ID / actor), Clear All + active-filter badge.
 */
const FilterPanel = ({ filters = {}, onFiltersChange, onFilterChange }) => {
  const [open, setOpen] = useState(true);
  const emit = onFiltersChange ?? onFilterChange ?? (() => {});
  const update = (patch) => emit({ ...filters, ...patch });
  const multi = (pluralKey, singularKey, options, legend) => {
    const selected = toArray(filters[pluralKey] ?? filters[singularKey]);
    return (
      <fieldset className="min-w-[min(200px,100%)]">
        <legend className="mb-1 text-sm font-medium text-gray-700">{legend}</legend>
        <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
          {options.map((opt) => (
            <label key={opt} className={`flex min-h-[44px] cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-xs sm:min-h-0 ${selected.includes(opt) ? 'border-indigo-500 bg-indigo-50' : 'border-gray-200'}`}>
              <input type="checkbox" checked={selected.includes(opt)} className="h-3.5 w-3.5 accent-indigo-600"
                onChange={() => {
                  const next = selected.includes(opt) ? selected.filter((s) => s !== opt) : [...selected, opt];
                  update({ [pluralKey]: next.join(','), [singularKey]: next.length === 1 ? next[0] : '' });
                }} />
              {label(opt)}
            </label>))}
        </div>
      </fieldset>);
  };
  const activeCount = ['query', 'start', 'end'].filter((k) => filters[k]).length
    + toArray(filters.actions ?? filters.action).length
    + toArray(filters.targetTypes ?? filters.targetType).length
    + toArray(filters.statuses ?? filters.status).length
    + toArray(filters.classifications ?? filters.classification).length;
  const input = 'min-h-[44px] w-full max-w-full rounded-xl border px-3 py-2 text-base sm:text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500';
  return (
    <div className="mb-4 rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-gray-900">
          Filters{activeCount > 0 && <span className="ml-2 rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-800" aria-label={`${activeCount} active filters`}>{activeCount}</span>}
        </div>
        <span className="flex gap-2">
          <button type="button" onClick={() => emit({ ...EMPTY_AUDIT_FILTERS })}
            className="min-h-[44px] rounded-lg px-3 py-1.5 text-xs font-medium text-indigo-600 hover:bg-indigo-50 sm:min-h-0">Clear All</button>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
            className="min-h-[44px] rounded-lg border px-3 py-1.5 text-xs hover:bg-gray-50 sm:min-h-0">{open ? 'Collapse' : 'Expand'}</button>
        </span>
      </div>
      {open && (
        <div className="mt-3 flex flex-wrap gap-4">
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="audit-search">Search target ID or actor</label>
            <input id="audit-search" type="search" maxLength={255} className={input} placeholder="Target ID, name or email"
              value={filters.query ?? filters.search ?? ''} onChange={(e) => update({ query: e.target.value })} />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="audit-start">Start date</label>
            <input id="audit-start" type="date" className={input} value={filters.start ?? ''}
              onChange={(e) => update({ start: e.target.value })} />
          </div>
          <div>
            <label className="mb-1 block text-sm font-medium text-gray-700" htmlFor="audit-end">End date</label>
            <input id="audit-end" type="date" className={input} value={filters.end ?? ''}
              aria-invalid={Boolean(filters.start && filters.end && filters.end < filters.start)}
              onChange={(e) => update({ end: e.target.value })} />
            {filters.start && filters.end && filters.end < filters.start && (
              <p className="mt-1 text-xs text-red-600" role="alert">End date must be on or after the start date.</p>)}
          </div>
          {multi('actions', 'action', AUDIT_LOG_ACTIONS, 'Action type')}
          {multi('targetTypes', 'targetType', AUDIT_LOG_TARGET_TYPES, 'Target type')}
          {multi('statuses', 'status', AUDIT_LOG_STATUSES, 'Status')}
          {multi('classifications', 'classification', COMPLIANCE_CLASSIFICATIONS, 'Classification')}
        </div>)}
    </div>);
};
export { FilterPanel };
export default FilterPanel;

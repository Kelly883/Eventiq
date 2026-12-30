import React, { useState } from 'react';
import { getDateRange, getDateRangeOptions } from '../utils';
const STATUSES = ['pending', 'calculated', 'approved', 'processing', 'completed', 'failed', 'cancelled'];
const CURRENCIES = ['NGN', 'USD', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR'];
const isoDate = (d) => (d ? d.toISOString().slice(0, 10) : '');
const input = 'min-h-[44px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-base text-slate-700 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm';
/**
 * Sticky filters: date range (start/end + period preset), status
 * multi-select (statuses[]), admin currency/event/search.
 * Mobile: collapses behind a Filters button. onFilterChange alias supported.
 */
const FilterBar = ({ filters = {}, onFiltersChange, onFilterChange, showAdminFilters = false }) => {
  const [open, setOpen] = useState(false);
  const emit = onFiltersChange ?? onFilterChange ?? (() => {});
  const set = (patch) => emit({ ...filters, ...patch });
  const selected = filters.statuses ?? (filters.status ? [filters.status] : []);
  const toggleStatus = (status) => {
    const next = selected.includes(status) ? selected.filter((s) => s !== status) : [...selected, status];
    set({ statuses: next, status: next.length === 1 ? next[0] : '' });
  };
  const activeCount = selected.length + ['currency', 'eventId', 'search', 'start_date', 'end_date', 'min_revenue', 'max_revenue'].filter((k) => filters[k]).length;
  const panel = (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <fieldset>
        <legend className="mb-1 text-xs font-bold uppercase tracking-wider text-slate-500">Status</legend>
        <div className="flex flex-wrap gap-2">
          {STATUSES.map((status) => (
            <label key={status} className={`flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium transition sm:min-h-[36px] ${selected.includes(status) ? 'border-indigo-600 bg-indigo-600 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700'}`}>
              <input type="checkbox" checked={selected.includes(status)} onChange={() => toggleStatus(status)} className="h-4 w-4 accent-indigo-600" />
              {status[0].toUpperCase() + status.slice(1)}
            </label>))}
        </div>
      </fieldset>
      <div>
        <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500" htmlFor="payout-period-filter">Payout period</label>
        <select id="payout-period-filter" value={filters.dateRange || ''} className={input}
          onChange={(e) => {
            if (!e.target.value) { set({ dateRange: '', start_date: '', end_date: '' }); return; }
            const range = getDateRange(e.target.value);
            set({ dateRange: e.target.value, start_date: isoDate(range.start), end_date: isoDate(range.end) });
          }}>
          <option value="">Select period</option>
          {getDateRangeOptions().filter((o) => o.value !== 'custom').map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>
      <div>
        <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500" htmlFor="payout-start-date">Start date</label>
        <input id="payout-start-date" type="date" value={filters.start_date || ''} className={input}
          onChange={(e) => set({ start_date: e.target.value, dateRange: '' })} />
      </div>
      <div>
        <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500" htmlFor="payout-end-date">End date</label>
        <input id="payout-end-date" type="date" value={filters.end_date || ''} className={input}
          aria-invalid={Boolean(filters.start_date && filters.end_date && filters.end_date < filters.start_date)}
          onChange={(e) => set({ end_date: e.target.value, dateRange: '' })} />
        {filters.start_date && filters.end_date && filters.end_date < filters.start_date && (
          <p className="mt-1 text-xs text-red-600" role="alert">End date must be on or after the start date.</p>)}
      </div>
      {showAdminFilters && (<>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500" htmlFor="payout-currency-filter">Currency</label>
          <select id="payout-currency-filter" value={filters.currency || ''} onChange={(e) => set({ currency: e.target.value })} className={input}>
            <option value="">All Currencies</option>
            {CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500" htmlFor="payout-event-filter">Event ID</label>
          <input id="payout-event-filter" type="number" min="1" value={filters.eventId || ''} placeholder="Any event"
            onChange={(e) => set({ eventId: e.target.value })} className={input} />
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500" htmlFor="payout-min-revenue">Min revenue</label>
          <input id="payout-min-revenue" type="number" min="0" value={filters.min_revenue || ''} placeholder="Any"
            onChange={(e) => set({ min_revenue: e.target.value })} className={input} />
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500" htmlFor="payout-max-revenue">Max revenue</label>
          <input id="payout-max-revenue" type="number" min="0" value={filters.max_revenue || ''} placeholder="Any"
            aria-invalid={Boolean(filters.min_revenue && filters.max_revenue && Number(filters.max_revenue) < Number(filters.min_revenue))}
            onChange={(e) => set({ max_revenue: e.target.value })} className={input} />
          {filters.min_revenue && filters.max_revenue && Number(filters.max_revenue) < Number(filters.min_revenue) && (
            <p className="mt-1 text-xs text-red-600" role="alert">Max revenue must be at least min revenue.</p>)}
        </div>
        <div>
          <label className="mb-1 block text-xs font-bold uppercase tracking-wider text-slate-500" htmlFor="payout-search-filter">Search</label>
          <input id="payout-search-filter" type="search" value={filters.search || ''} placeholder="Organizer or reference"
            onChange={(e) => set({ search: e.target.value })} className={input} />
        </div>
      </>)}
      <div className="flex items-end">
        <button type="button" onClick={() => emit({})}
          className="min-h-[44px] rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm hover:text-indigo-700">Reset</button>
      </div>
    </div>);
  return (
    <div className="rounded-3xl border border-slate-100 bg-white p-3 shadow-sm sm:p-5">
      {/* Mobile collapsed state is a single full-width toggle row —
          a small button alone in a tall padded box read as an empty
          broken panel. The hint says what tapping reveals. */}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl bg-slate-50 px-3 py-2 text-left text-sm font-bold text-slate-800 sm:hidden">
        <span>
          Filters{activeCount ? ` (${activeCount} active)` : ''}
          {!open && <span className="block text-xs font-normal text-gray-500">Status, payout period and dates</span>}
        </span>
        <span aria-hidden className="text-gray-500">{open ? '▴' : '▾'}</span>
      </button>
      <div className={`${open ? 'mt-4 block' : 'hidden'} sm:mt-0 sm:block`}>{panel}</div>
    </div>);
};
export default FilterBar;

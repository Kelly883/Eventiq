import React from 'react';
import { PAYMENT_STATUSES, humanStatus } from './paymentFormat';

// 16px on phones (no iOS zoom), 44px targets, visible labels.
const inputClass = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-base min-h-[44px] text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-200 sm:text-sm';
const labelClass = 'mb-1 block text-xs font-semibold uppercase tracking-wide text-slate-500';

// Search/method debounced (~300ms); selects/dates apply immediately.
export const PaymentFilters = ({ filters, onFiltersChange }) => {
  const [search, setSearch] = React.useState(filters?.search ?? '');
  const [paymentMethod, setPaymentMethod] = React.useState(filters?.paymentMethod ?? '');
  const filtersRef = React.useRef(filters);
  filtersRef.current = filters;
  const changeRef = React.useRef(onFiltersChange);
  changeRef.current = onFiltersChange;

  React.useEffect(() => { setSearch(filters?.search ?? ''); }, [filters?.search]);
  React.useEffect(() => { setPaymentMethod(filters?.paymentMethod ?? ''); }, [filters?.paymentMethod]);

  React.useEffect(() => {
    if (search === (filtersRef.current?.search ?? '')) return undefined;
    const timer = setTimeout(() => changeRef.current?.({ ...filtersRef.current, search }), 300);
    return () => clearTimeout(timer);
  }, [search]);

  React.useEffect(() => {
    if (paymentMethod === (filtersRef.current?.paymentMethod ?? '')) return undefined;
    const timer = setTimeout(() => changeRef.current?.({ ...filtersRef.current, paymentMethod }), 300);
    return () => clearTimeout(timer);
  }, [paymentMethod]);

  const hasFilters = Boolean(filters?.search || filters?.status || filters?.paymentMethod || filters?.date_from || filters?.date_to);
  const clear = () => onFiltersChange?.({ ...filters, search: '', status: '', paymentMethod: '', date_from: '', date_to: '' });

  return (
    <div className="rounded-3xl border border-slate-200 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm font-semibold text-slate-900">Payment Filters</div>
        {hasFilters && (
          <button type="button" onClick={clear}
            className="min-h-[44px] rounded-xl px-3 text-sm font-semibold text-indigo-700 hover:bg-indigo-50">
            Clear filters
          </button>
        )}
      </div>
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <label className="block">
          <span className={labelClass}>Search</span>
          <input className={inputClass} placeholder="Reference or email..."
            value={search} onChange={(e) => setSearch(e.target.value)}
            aria-label="Search reference or email" />
        </label>
        <label className="block">
          <span className={labelClass}>Status</span>
          <select className={inputClass} value={filters?.status ?? ''}
            onChange={(e) => onFiltersChange?.({ ...filters, status: e.target.value })}
            aria-label="Status">
            <option value="">All statuses</option>
            {PAYMENT_STATUSES.map((status) => (
              <option key={status} value={status}>{humanStatus(status)}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className={labelClass}>Method</span>
          <input className={inputClass} placeholder="e.g. card"
            value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}
            aria-label="Payment method" />
        </label>
        <label className="block">
          <span className={labelClass}>From date</span>
          <input type="date" className={inputClass} value={filters?.date_from ?? ''}
            onChange={(e) => onFiltersChange?.({ ...filters, date_from: e.target.value })}
            aria-label="From date" />
        </label>
        <label className="block">
          <span className={labelClass}>To date</span>
          <input type="date" className={inputClass} value={filters?.date_to ?? ''}
            onChange={(e) => onFiltersChange?.({ ...filters, date_to: e.target.value })}
            aria-label="To date" />
        </label>
      </div>
      {filters?.date_from && filters?.date_to && filters.date_from > filters.date_to && (
        <p className="mt-2 text-sm text-red-700" role="alert">From date is after to date — no payments can match.</p>
      )}
    </div>
  );
};

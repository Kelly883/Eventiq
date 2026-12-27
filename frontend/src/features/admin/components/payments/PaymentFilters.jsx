import React from 'react';
import { PAYMENT_STATUSES, humanStatus } from './paymentFormat';

const inputClass = 'border rounded px-3 py-2 text-sm min-h-[44px]';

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

  return (
    <div className="bg-white shadow rounded-lg p-4">
      <div className="text-sm font-semibold text-gray-900">Payment Filters</div>
      <div className="mt-3 flex gap-3 flex-wrap">
        <input className={inputClass} placeholder="Search reference or email..."
          value={search} onChange={(e) => setSearch(e.target.value)}
          aria-label="Search reference or email" />
        <select className={inputClass} value={filters?.status ?? ''}
          onChange={(e) => onFiltersChange?.({ ...filters, status: e.target.value })}
          aria-label="Status">
          <option value="">All statuses</option>
          {PAYMENT_STATUSES.map((status) => (
            <option key={status} value={status}>{humanStatus(status)}</option>
          ))}
        </select>
        <input className={inputClass} placeholder="Method (e.g. card)"
          value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}
          aria-label="Payment method" />
        <input type="date" className={inputClass} value={filters?.date_from ?? ''}
          onChange={(e) => onFiltersChange?.({ ...filters, date_from: e.target.value })}
          aria-label="From date" />
        <input type="date" className={inputClass} value={filters?.date_to ?? ''}
          onChange={(e) => onFiltersChange?.({ ...filters, date_to: e.target.value })}
          aria-label="To date" />
      </div>
      {filters?.date_from && filters?.date_to && filters.date_from > filters.date_to && (
        <p className="mt-2 text-sm text-red-700" role="alert">From date is after to date — no payments can match.</p>
      )}
    </div>
  );
};

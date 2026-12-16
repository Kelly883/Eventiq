import React from 'react';

export const PaymentFilters = ({ filters, onFiltersChange }) => (
  <div className="bg-white shadow rounded-lg p-4">
    <div className="text-sm font-semibold text-gray-900">Payment Filters</div>
    <div className="mt-3 flex gap-3 flex-wrap">
      <input
        className="border rounded px-3 py-2 text-sm"
        placeholder="Search reference or email..."
        value={filters?.search ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, search: e.target.value })}
      />
      <select
        className="border rounded px-3 py-2 text-sm"
        value={filters?.status ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, status: e.target.value })}
        aria-label="Status"
      >
        <option value="">All statuses</option>
        <option value="success">Success</option>
        <option value="pending">Pending</option>
        <option value="processing">Processing</option>
        <option value="failed">Failed</option>
        <option value="refunded">Refunded</option>
        <option value="partially_refunded">Partially refunded</option>
      </select>
      <input
        className="border rounded px-3 py-2 text-sm"
        placeholder="Method (e.g. card)"
        value={filters?.paymentMethod ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, paymentMethod: e.target.value })}
        aria-label="Payment method"
      />
      <input
        type="date"
        className="border rounded px-3 py-2 text-sm"
        value={filters?.date_from ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, date_from: e.target.value })}
        aria-label="From date"
      />
      <input
        type="date"
        className="border rounded px-3 py-2 text-sm"
        value={filters?.date_to ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, date_to: e.target.value })}
        aria-label="To date"
      />
    </div>
  </div>
);

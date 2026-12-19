import React from 'react';
import { getDateRange, getDateRangeOptions } from '../utils';

const STATUSES = ['pending', 'calculated', 'approved', 'processing', 'completed', 'failed', 'cancelled'];
const CURRENCIES = ['NGN', 'USD', 'GBP', 'EUR', 'GHS', 'KES', 'ZAR'];

const isoDate = (date) => (date ? date.toISOString().slice(0, 10) : '');

/**
 * Filters map to GET /admin/settlements params: status, currency,
 * event_id, start_date/end_date (from the date-range preset).
 */
const FilterBar = ({ filters, onFiltersChange, showAdminFilters = false }) => {
  const dateRangeOptions = getDateRangeOptions().filter((o) => o.value !== 'custom');
  const set = (patch) => onFiltersChange({ ...filters, ...patch });

  return (
    <div className="flex flex-wrap gap-4 p-4 bg-white border rounded-lg">
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="payout-status-filter">Status</label>
        <select
          id="payout-status-filter"
          value={filters.status || ''}
          onChange={(e) => set({ status: e.target.value })}
          className="px-3 py-2 border rounded-md"
        >
          <option value="">All Statuses</option>
          {STATUSES.map((status) => (
            <option key={status} value={status}>{status[0].toUpperCase() + status.slice(1)}</option>
          ))}
        </select>
      </div>

      {showAdminFilters && (
        <>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="payout-currency-filter">Currency</label>
            <select
              id="payout-currency-filter"
              value={filters.currency || ''}
              onChange={(e) => set({ currency: e.target.value })}
              className="px-3 py-2 border rounded-md"
            >
              <option value="">All Currencies</option>
              {CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="payout-event-filter">Event ID</label>
            <input
              id="payout-event-filter"
              type="number"
              min="1"
              value={filters.eventId || ''}
              onChange={(e) => set({ eventId: e.target.value })}
              placeholder="Any event"
              className="px-3 py-2 border rounded-md"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="payout-search-filter">Search</label>
            <input
              id="payout-search-filter"
              type="search"
              value={filters.search || ''}
              onChange={(e) => set({ search: e.target.value })}
              placeholder="Organizer or reference"
              className="px-3 py-2 border rounded-md"
            />
          </div>
        </>
      )}

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1" htmlFor="payout-date-filter">Date Range</label>
        <select
          id="payout-date-filter"
          value={filters.dateRange || ''}
          onChange={(e) => {
            const range = getDateRange(e.target.value);
            set({
              dateRange: e.target.value,
              start_date: isoDate(range.start),
              end_date: isoDate(range.end),
            });
          }}
          className="px-3 py-2 border rounded-md"
        >
          <option value="">Select Range</option>
          {dateRangeOptions.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </div>

      <div className="flex items-end">
        <button
          type="button"
          onClick={() => onFiltersChange({})}
          className="px-4 py-2 text-sm font-medium text-gray-700 bg-gray-100 rounded-md hover:bg-gray-200"
        >
          Reset
        </button>
      </div>
    </div>
  );
};

export default FilterBar;

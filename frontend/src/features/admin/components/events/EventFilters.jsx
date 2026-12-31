import React from 'react';

export const EventFilters = ({ filters, onFiltersChange }) => (
  <div className="bg-white shadow rounded-lg p-4">
    <div className="text-sm font-semibold text-gray-900">Event Filters</div>
    <div className="mt-3 flex gap-3 flex-wrap">
      <input
        className="min-h-[44px] border rounded px-3 py-2 text-sm"
        aria-label="Search events"
        placeholder="Search events..."
        value={filters?.search ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, search: e.target.value })}
      />
      <select
        className="min-h-[44px] border rounded px-3 py-2 text-sm"
        value={filters?.status ?? ''}
        onChange={(e) => onFiltersChange?.({ ...filters, status: e.target.value })}
        aria-label="Status"
      >
        <option value="">All statuses</option>
        <option value="published">Published</option>
        <option value="pending_review">Pending review</option>
        <option value="draft">Draft</option>
        <option value="flagged">Flagged</option>
        <option value="cancelled">Cancelled</option>
      </select>
    </div>
  </div>
);

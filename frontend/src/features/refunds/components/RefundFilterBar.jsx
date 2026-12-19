import React from 'react';

// GET /admin/refunds filters: status, event_id, and search (refund
// reference / user name or email — sent when set; validated client-side
// in refundService.validateAdminRefundFilters).
const RefundFilterBar = ({ filters, setFilters, errors = {} }) => (
  <div className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
    <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
      <div>
        <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="refund-status-filter">Status</label>
        <select id="refund-status-filter" value={filters.status}
          onChange={(e) => setFilters({ ...filters, status: e.target.value })}
          className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500">
          <option value="">All Statuses</option>
          <option value="pending">Pending</option>
          <option value="approved">Approved</option>
          <option value="rejected">Rejected</option>
          <option value="processing">Processing</option>
          <option value="completed">Completed</option>
          <option value="failed">Failed</option>
        </select>
      </div>
      <div>
        <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="refund-event-filter">Event ID</label>
        <input id="refund-event-filter" type="number" min="1" value={filters.eventId}
          onChange={(e) => setFilters({ ...filters, eventId: e.target.value })}
          placeholder="Any event"
          aria-invalid={Boolean(errors.eventId)}
          className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        {errors.eventId && <p className="mt-1 text-xs text-red-600">{errors.eventId}</p>}
      </div>
      <div>
        <label className="mb-1 block text-sm font-medium text-slate-700" htmlFor="refund-search-filter">Search reference / user</label>
        <input id="refund-search-filter" type="search" maxLength={100} value={filters.search ?? ''}
          onChange={(e) => setFilters({ ...filters, search: e.target.value })}
          placeholder="Reference, name or email"
          className="w-full rounded-lg border px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500" />
        {errors.search && <p className="mt-1 text-xs text-red-600">{errors.search}</p>}
      </div>
      <div className="flex items-end">
        <button type="button" onClick={() => setFilters({ status: '', eventId: '', search: '' })}
          className="rounded-lg px-4 py-2 text-sm font-medium text-indigo-600 hover:bg-indigo-50">
          Clear Filters
        </button>
      </div>
    </div>
  </div>
);

export default RefundFilterBar;

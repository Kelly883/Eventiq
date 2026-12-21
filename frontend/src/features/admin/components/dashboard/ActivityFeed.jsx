import React, { useMemo, useState } from 'react';

/**
 * Activity feed. The filter input is always mounted — including during
 * loading, empty and no-match states — so 30s polling refreshes never
 * unmount it and steal focus or lose the typed filter.
 */
export const ActivityFeed = ({ loading, isLoading, data, activities, error, onRefresh, filter = '', onFilterChange, onClearFilter, collapsible = true }) => {
  const [open, setOpen] = useState(true);
  loading = loading ?? isLoading;
  data = data ?? activities;
  const filteredActivity = useMemo(() => {
    const rows = data || [];
    if (!filter) return rows;
    const needle = filter.toLowerCase();
    return rows.filter(
      (item) =>
        item.action?.toLowerCase().includes(needle) ||
        item.description?.toLowerCase().includes(needle) ||
        item.targetType?.toLowerCase().includes(needle) ||
        item.performedByName?.toLowerCase().includes(needle),
    );
  }, [data, filter]);

  const truncateName = (name, maxLength = 30) =>
    !name ? '' : name.length <= maxLength ? name : `${name.substring(0, maxLength - 1)}…`;

  return (
    <div className="p-4" aria-label="Activity feed">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold text-gray-900">Recent admin activity</h2>
        <span className="flex gap-2">
          {onRefresh && <button type="button" onClick={onRefresh} className="min-h-[44px] rounded border px-3 py-1 text-xs hover:bg-gray-100 sm:min-h-0">Refresh</button>}
          {collapsible && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-[44px] rounded border px-3 py-1 text-xs hover:bg-gray-100 sm:min-h-0">{open ? 'Collapse' : 'Expand'}</button>}
        </span>
      </div>
      {error && <p className="mt-2 rounded bg-red-50 p-3 text-sm text-red-800" role="alert">{typeof error === 'string' ? error : error.message}</p>}
      <div className={open ? '' : 'hidden'}>
      <div className="mt-2 flex items-center gap-2">
        <input
          type="text"
          value={filter}
          placeholder="Filter activities..."
          className="min-w-0 flex-1 rounded border border-gray-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary-500 focus:border-primary-500"
          aria-label="Filter activities"
          onChange={onFilterChange}
        />
        <button
          type="button"
          onClick={onClearFilter}
          className="px-3 py-2 rounded border border-gray-300 text-sm hover:bg-gray-100 transition-colors"
          aria-label="Clear filter"
        >
          Clear
        </button>
      </div>

      {loading && !(data || []).length ? (
        <div className="animate-pulse h-32 bg-gray-100 rounded mt-4" aria-live="polite" aria-busy="true" />
      ) : filteredActivity.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">
          {(data || []).length === 0
            ? 'No recent admin activity.'
            : 'No activity matches the filter. Clear it to see all recent activity.'}
        </p>
      ) : (
        <>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[560px] rounded border border-gray-200">
              <thead>
                <tr className="bg-gray-50">
                  <th className="p-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider" scope="col">Action</th>
                  <th className="p-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider" scope="col">Target</th>
                  <th className="p-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider" scope="col">User</th>
                  <th className="p-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider" scope="col">Date</th>
                </tr>
              </thead>
              <tbody>
                {filteredActivity.map((item) => (
                  <tr key={item.id} className="hover:bg-gray-50 transition-colors">
                    <td className="p-3 text-sm font-medium text-gray-900">
                      {item.action?.replace(/_/g, ' ') || '—'}
                    </td>
                    <td className="p-3 text-sm text-gray-500">{item.targetType || '—'}</td>
                    <td className="p-3 text-sm text-gray-500">
                      {item.performedByName ? truncateName(item.performedByName) : '—'}
                    </td>
                    <td className="p-3 text-sm text-gray-400">
                      {item.createdAt ? new Date(item.createdAt).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-gray-500">
            Showing {filteredActivity.length} of {(data || []).length} recent admin actions
            (refreshes every 30 seconds)
          </p>
        </>
      )}
      </div>
    </div>
  );
};
import React, { useMemo, useState } from 'react';

const relativeTime = (ts) => {
  if (!ts) return '—';
  const then = new Date(ts).getTime();
  if (Number.isNaN(then)) return '—';
  const secs = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (secs < 60) return 'just now';
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
};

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
    <section className="rounded-2xl border border-slate-200 bg-white p-3 shadow-sm sm:p-4" aria-label="Activity feed">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold text-slate-900">
          <span aria-hidden="true" className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-100 text-indigo-600">
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2" /></svg>
          </span>
          Recent admin activity
        </h2>
        <span className="flex flex-wrap gap-2">
          {onRefresh && <button type="button" onClick={onRefresh} className="min-h-[44px] rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">Refresh</button>}
          {collapsible && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-[44px] rounded-lg border border-slate-300 px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">{open ? 'Collapse' : 'Expand'}</button>}
        </span>
      </div>
      {error && <p className="mt-3 rounded-xl bg-rose-50 p-3 text-sm text-rose-800" role="alert">{typeof error === 'string' ? error : error.message}</p>}
      <div className={open ? '' : 'hidden'}>
      <div className="mt-3 flex items-center gap-2">
        <input
          type="text"
          value={filter}
          placeholder="Filter activities..."
          className="min-h-[44px] min-w-0 flex-1 rounded-lg border border-slate-300 px-3 py-2 text-base focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500 sm:text-sm"
          aria-label="Filter activities"
          onChange={onFilterChange}
        />
        <button
          type="button"
          onClick={onClearFilter}
          className="min-h-[44px] rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
          aria-label="Clear filter"
        >
          Clear
        </button>
      </div>

      {loading && !(data || []).length ? (
        <div className="mt-4 space-y-2" aria-live="polite" aria-busy="true" aria-label="Loading activity">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} aria-hidden="true" className="h-11 animate-pulse rounded-xl bg-slate-100" />
          ))}
        </div>
      ) : filteredActivity.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center">
          <p className="text-sm font-medium text-slate-700">
            {(data || []).length === 0
              ? 'No recent admin activity.'
              : 'No activity matches the filter. Clear it to see all recent activity.'}
          </p>
          {(data || []).length === 0 && (
            <p className="mt-0.5 text-xs text-slate-500">Admin actions will appear here as they happen.</p>
          )}
        </div>
      ) : (
        <>
          <ul className="mt-3 divide-y divide-slate-100">
            {filteredActivity.map((item) => (
              <li key={item.id} className="flex items-start gap-3 py-2.5">
                <span aria-hidden="true" className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.status === 'failed' || item.status === 'failure' ? 'bg-rose-500' : 'bg-emerald-500'}`} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium capitalize text-slate-900">
                    {item.action?.replace(/[._]/g, ' ') || '—'}
                  </p>
                  <p className="truncate text-xs text-slate-500">
                    {[item.targetType, item.performedByName ? truncateName(item.performedByName) : null].filter(Boolean).join(' · ') || '—'}
                  </p>
                </div>
                {item.createdAt ? (
                  <time dateTime={item.createdAt} title={new Date(item.createdAt).toLocaleString()} className="shrink-0 text-xs text-slate-400">
                    {relativeTime(item.createdAt)}
                  </time>
                ) : (
                  <span className="shrink-0 text-xs text-slate-400">—</span>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-slate-500">
            Showing {filteredActivity.length} of {(data || []).length} recent admin actions
            (refreshes every 30 seconds)
          </p>
        </>
      )}
      </div>
    </section>
  );
};
